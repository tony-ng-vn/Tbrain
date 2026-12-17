// Phase 2 walking skeleton: agent-session ingestion (issue #12).
// Sweeps the local session archive plus the live transcripts directory,
// parses settled sessions into conversation renderings, and writes them
// into the evidence store -- by shelling out to scripts/brain.mjs's own
// verbs, so the sensitive-pattern scrub and the no-delete tripwire cover
// this pipeline automatically (one write path, always).
//
// The exposure boundary is HERE, not at capture: archiving is a local
// copy of already-local files; this script is what moves text to the
// cloud database. Three guards run before any insert, in order:
//   1. the allowlist (machine-local config: only named projects ingest),
//   2. DB exclusions on the source row (thread skips by project; person/
//      topic skip the whole episode -- zero rows, per ADR 0002),
//   3. the sensitive-pattern scrub inside the controlled writer, before
//      rendering stored spans so their offsets remain exact.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, basename } from "node:path";
import { homedir } from "node:os";
import { tmpdir } from "node:os";
import { parseClaudeSessionTurns, parseCodexSessionTurns, renderEpisode, SESSION_PARSER_VERSION } from "./lib/session-parser.mjs";
import { cli } from "./lib/brain-cli.mjs";
import { loadEnvLocal, makeClient, schemaTables } from "./brain.mjs";
import { listSessionCheckpoints } from "./lib/session-sync.mjs";
import { acquireProcessLock } from "./lib/process-lock.mjs";
import { createCaptureCursor } from "./lib/session-capture-cursor.mjs";
import { runTracedCli, recordTraceInput } from "./lib/operation-cli.mjs";
import { safeErrorCode } from "./lib/operation-metadata.mjs";

// Share one writer process and connection across small sessions. Each session
// still commits independently. Flush large transcripts early to bound memory.
const EPISODE_CHUNK_SIZE = 32;
const CHUNK_MAX_RAW_BYTES = 4 * 1024 * 1024;
const DEFAULT_INGEST_LOCK_PATH = join(tmpdir(), "fuzzy-brain-ingest-sessions.lock");

export function acquireIngestLock(lockPath = process.env.FUZZY_BRAIN_INGEST_LOCK || DEFAULT_INGEST_LOCK_PATH) {
  return acquireProcessLock(lockPath, "session ingestion");
}

export function loadConfig() {
  const path = process.env.FUZZY_BRAIN_INGEST_CONFIG || join(homedir(), ".fuzzy-brain", "ingest.json");
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`no ingest config at ${path}; create it with at least {"allowlist": [...]}`);
  }
  // No allowlist means no cloud writes, full stop -- refusing is the safe
  // default, never "ingest everything because config was missing". The one
  // way to open the gate wide is the exact string "*": a deliberate,
  // human-written wildcard, never an inferred or defaulted one.
  const wildcard = cfg.allowlist === "*";
  if (!wildcard && (!Array.isArray(cfg.allowlist) || cfg.allowlist.length === 0)) {
    throw new Error('ingest config needs a non-empty allowlist (or the explicit wildcard "*"); nothing ingests without one');
  }
  if (!wildcard && cfg.allowlist.some((entry) => typeof entry !== "string" || entry.trim().length === 0)) {
    throw new Error("every ingest allowlist entry must be a non-blank string");
  }
  const settledHours = cfg.settledHours ?? 24;
  if (typeof settledHours !== "number" || !Number.isFinite(settledHours) || settledHours < 0) {
    throw new Error("settledHours must be a finite, non-negative number");
  }
  return {
    allowlist: wildcard ? "*" : cfg.allowlist.map((entry) => entry.trim()),
    settledHours,
    sourceKind: cfg.sourceKind ?? "claude_code_session",
    sourceLabel: cfg.sourceLabel ?? "claude-code",
    codexSourceLabel: cfg.codexSourceLabel ?? "codex",
    archiveRoot: cfg.archiveRoot ?? join(homedir(), ".fuzzy-brain", "session-archive"),
    liveProjectsDir: cfg.liveProjectsDir ?? join(homedir(), ".claude", "projects"),
    codexSessionsDir: cfg.codexSessionsDir ?? join(homedir(), ".codex", "sessions"),
    captureProgressDir: process.env.FUZZY_BRAIN_CAPTURE_PROGRESS_DIR
      || (process.env.BRAIN_SCHEMA === "brain_dev" ? null : join(homedir(), ".fuzzy-brain", "capture-progress")),
  };
}

// One admission predicate for every source's gate, so the wildcard and the
// substring form can never drift apart between pipelines.
export function admits(allowlist, value) {
  if (allowlist === "*") return true;
  return allowlist.some((a) => value.includes(a));
}

// Candidate session files by session id; on duplicates (archived AND still
// live) the larger file wins -- it holds more of the conversation.
function gatherCandidates(cfg) {
  const candidates = new Map();
  const scan = (dir) => {
    if (!existsSync(dir)) return;
    for (const slug of readdirSync(dir)) {
      const projectDir = join(dir, slug);
      let entries;
      try {
        entries = readdirSync(projectDir);
      } catch {
        continue; // not a directory
      }
      for (const name of entries) {
        if (!name.endsWith(".jsonl")) continue;
        const file = join(projectDir, name);
        const sessionId = basename(name, ".jsonl");
        let st;
        try {
          st = statSync(file);
        } catch {
          continue;
        }
        // Larger file wins (holds more conversation); on a size tie the
        // later-scanned live file wins, so settledness is judged by the
        // live transcript's real last-write time, not an archive copy's.
        const existing = candidates.get(sessionId);
        if (!existing || st.size >= existing.size) {
          candidates.set(sessionId, { file, slug, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs });
        }
      }
    }
  };
  scan(join(cfg.archiveRoot, "claude-code"));
  scan(cfg.liveProjectsDir);
  return candidates;
}

// Codex rollouts live under date-partitioned dirs with no project slug in
// the path, so allowlisting happens after parse, on the session's cwd.
function gatherCodexCandidates(cfg) {
  const candidates = new Map();
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      let st;
      try {
        st = statSync(path);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(path);
      } else if (name.endsWith(".jsonl")) {
        const m = name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
        const sessionId = m ? m[1] : basename(name, ".jsonl");
        const existing = candidates.get(sessionId);
        if (!existing || st.size >= existing.size) {
          candidates.set(sessionId, { file: path, slug: "codex", size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs });
        }
      }
    }
  };
  walk(cfg.codexSessionsDir);
  return candidates;
}

function newCounts() {
  return {
    scanned: 0,
    attempted: 0,
    deferred: 0,
    notSettled: 0,
    allowlistSkipped: 0,
    excluded: 0,
    noTonyTurns: 0,
    alreadyIngested: 0,
    unparseable: 0,
    failed: 0,
    ingested: 0,
    evidenceRows: 0,
  };
}

// Check exclusions against the original local rendering. The controlled writer
// rechecks current exclusions, then scrubs and renders the spans before storing them.
function prepareEpisode(source, exclusions, locator, parsed, threadHaystack, counts) {
  const { raw, spans } = renderEpisode(parsed.turns);

  const rawLower = exclusions.length ? raw.toLowerCase() : "";
  const hit = exclusions.find((x) =>
    x.kind === "thread"
      ? threadHaystack.toLowerCase().includes(String(x.value).toLowerCase())
      : rawLower.includes(String(x.value).toLowerCase()),
  );
  if (hit) {
    counts.excluded++;
    return null;
  }

  return {
    source_id: source.id,
    source_locator: locator,
    raw,
    occurred_at: parsed.occurredAt,
    occurred_until: parsed.occurredUntil,
    thread_context: threadHaystack,
    evidence: spans.map((s, index) => ({
      quote: s.text,
      start_offset: s.start,
      end_offset: s.end,
      speaker: s.speaker,
      occurred_at: s.ts,
      omitted_before: parsed.turns[index].omittedBefore ?? 0,
    })),
  };
}

export function sessionFileIsUnchanged(checkpoints, sessionId, mtimeMs, size, ctimeMs) {
  return checkpoints.some(checkpoint => checkpoint.session_key === sessionId
    && checkpoint.parser_version === SESSION_PARSER_VERSION
    && (checkpoint.file_ctime_ms == null || checkpoint.file_ctime_ms === ctimeMs)
    && checkpoint.file_mtime_ms === mtimeMs && checkpoint.file_size === size);
}

// Read only this source on one connection. All writes, including registration,
// still go through the controlled CLI. A failed source cannot poison the next.
async function loadSessionState(kind, label, keys) {
  const schema = process.env.BRAIN_SCHEMA || "public";
  const { sources } = schemaTables(schema);
  const client = makeClient();
  try {
    await client.connect();
    const { rows: [source] } = await client.query(
      `select id, exclusions from ${sources} where kind = $1 and label = $2`, [kind, label]);
    if (source) return { source, checkpoints: await listSessionCheckpoints(client, schema, source.id, keys) };
  } finally {
    await client.end();
  }
  return { source: cli("add-source", [], { kind, label }), checkpoints: [] };
}

export function logCaptureFailure(stage, error, count = 1) {
  console.error(JSON.stringify({ event: "session_capture.failed",
    stage: ["prepare", "batch", "claude", "codex", "startup"].includes(stage) ? stage : "unknown",
    error_code: safeErrorCode(error?.code), count: Number.isSafeInteger(count) && count >= 0 ? count : 1 }));
}

// Reconcile a batch through one process and connection, with one transaction per session.
// A failed reply leaves its checkpoint available to the identical retry.
function flushChunk(buffer, submitChunk, counts, retryFull) {
  if (buffer.length === 0) return;
  const chunk = buffer.splice(0, buffer.length);
  let results;
  try {
    results = submitChunk(chunk);
  } catch (err) {
    counts.failed += chunk.length;
    logCaptureFailure("batch", err, chunk.length);
    return;
  }
  for (let [index, r] of results.entries()) {
    const item = chunk[index];
    if (r?.error === "conflict" && item?.resume_from) {
      try {
        const full = retryFull(item.source_locator);
        if (full) [r] = submitChunk([full]);
      } catch { r = { error: "unavailable" }; }
    }
    if (r?.error === "excluded") {
      counts.excluded++;
    } else if (r && r.error) {
      counts.failed++;
      logCaptureFailure("batch", { code: r.error });
    } else if (r.replayed || (r.state === "committed" && r.evidence_count === 0)) {
      counts.alreadyIngested++;
    } else {
      counts.ingested++;
      counts.evidenceRows += r.evidence_count;
    }
  }
}

export function processClaudeSessions(cfg, settledBefore, deps = {}) {
  return processSessions("claude", cfg, settledBefore, deps);
}

export function processCodexSessions(cfg, settledBefore, deps = {}) {
  return processSessions("codex", cfg, settledBefore, deps);
}

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function parseCandidate(cand, parse, checkpoint, codex) {
  const bytes = readFileSync(cand.file);
  const after = statSync(cand.file);
  if (bytes.length !== cand.size || after.mtimeMs !== cand.mtimeMs || after.ctimeMs !== cand.ctimeMs) {
    throw new Error("Session changed while reading.");
  }
  const previous = checkpoint?.prefix;
  let offset = 0, cwd = null;
  if (previous && checkpoint.parser_version === SESSION_PARSER_VERSION
    && previous.bytes > 0 && previous.bytes < bytes.length
    && (bytes[previous.bytes - 1] === 10 || bytes[previous.bytes] === 10)
    && sha256(bytes.subarray(0, previous.bytes)) === previous.digest) {
    if (codex) {
      // Recheck the original allowlist input locally. Never persist a cwd.
      try {
        const first = JSON.parse(bytes.toString("utf8", 0, bytes.indexOf(10)));
        if (first.type === "session_meta" && typeof first.payload?.cwd === "string") cwd = first.payload.cwd;
      } catch { /* Unknown header: parse the whole file. */ }
    }
    if (!codex || cwd !== null) offset = previous.bytes;
  }
  const state = offset ? { hadUser: true, pendingTools: previous.pendingTools } : {};
  const parsed = parse(bytes.toString("utf8", offset), state);
  if (!parsed) return {};
  if (cwd !== null) parsed.cwd = cwd;
  // A partial final JSON line must be presented to the parser again when
  // the next write finishes it. A complete unterminated line needs a separator.
  let end = bytes.length;
  if (bytes.at(-1) !== 10) {
    const tail = bytes.lastIndexOf(10) + 1;
    try { JSON.parse(bytes.toString("utf8", tail)); }
    catch { end = tail; }
  }
  return { parsed, progress: {
    prefix: { bytes: end, digest: sha256(bytes.subarray(0, end)), pendingTools: state.pendingTools },
    ...(offset && { resume_from: checkpoint.checkpoint_id }),
  } };
}

async function processSessions(provider, cfg, settledBefore, deps) {
  const limit = validSessionLimit(cfg.sessionLimit ?? null);
  const codex = provider === "codex";
  const parse = codex ? parseCodexSessionTurns : parseClaudeSessionTurns;
  const load = deps.loadSessionState ?? loadSessionState;
  const candidates = codex ? gatherCodexCandidates(cfg) : gatherCandidates(cfg);
  // Pass one array parameter so PostgreSQL can choose the plan for this set.
  // The attempt limit does not bound how many unchanged files we may scan.
  const keys = [...candidates.keys()];
  const { source, checkpoints } = codex
    ? await load("codex_session", cfg.codexSourceLabel, keys)
    : await load(cfg.sourceKind, cfg.sourceLabel, keys);
  const exclusions = source.exclusions ?? [];
  const existing = Map.groupBy(checkpoints, row => row.session_key);
  const prepare = deps.prepare ?? prepareEpisode;
  const submitChunk = deps.submitChunk ?? ((chunk) => cli("sync-session", [], chunk));
  const counts = newCounts();
  const buffer = [];
  let pendingBytes = 0;

  function prepareCandidate(sessionId, cand, checkpoint) {
    let candidate;
    try { candidate = parseCandidate(cand, parse, checkpoint, codex); }
    catch {
      counts.unparseable++;
      return null;
    }
    const { parsed, progress } = candidate;
    if (!parsed) {
      counts.noTonyTurns++;
      return null;
    }
    if (codex && !admits(cfg.allowlist, parsed.cwd ?? "")) {
      counts.allowlistSkipped++;
      return null;
    }
    const context = codex ? parsed.cwd ?? "codex" : `${cand.slug} ${parsed.cwd ?? ""}`;
    const payload = prepare(source, exclusions, sessionId, parsed, context, counts);
    return payload && { ...payload, ...progress, file_mtime_ms: cand.mtimeMs, file_size: cand.size, file_ctime_ms: cand.ctimeMs };
  }
  const flush = () => flushChunk(buffer, submitChunk, counts, id => prepareCandidate(id, candidates.get(id)));

  const cursor = deps.cursor ?? progressCursor(cfg, source.id, limit);
  let lastScanned = null;
  for (const [sessionId, cand] of candidateQueue(candidates, cursor)) {
    if (limit !== null && counts.attempted >= limit) {
      counts.deferred = candidates.size - counts.scanned;
      break;
    }
    counts.scanned++;
    lastScanned = sessionId;
    if (cand.mtimeMs > settledBefore) {
      counts.notSettled++;
      continue;
    }
    // Claude exposes a project slug before we read the file. Codex needs the parsed cwd.
    if (!codex && !admits(cfg.allowlist, cand.slug)) {
      counts.allowlistSkipped++;
      continue;
    }
    if (sessionFileIsUnchanged(existing.get(sessionId) ?? [], sessionId, cand.mtimeMs, cand.size, cand.ctimeMs)) {
      counts.alreadyIngested++;
      continue;
    }
    let payload;
    try {
      payload = prepareCandidate(sessionId, cand, exclusions.length ? null : existing.get(sessionId)?.[0]);
    } catch (err) {
      counts.attempted++;
      counts.failed++;
      logCaptureFailure("prepare", err);
      continue;
    }
    if (payload) {
      counts.attempted++;
      buffer.push(payload);
      pendingBytes += Buffer.byteLength(payload.raw, "utf8");
      if (buffer.length >= EPISODE_CHUNK_SIZE || pendingBytes >= CHUNK_MAX_RAW_BYTES) {
        flush();
        pendingBytes = 0;
      }
    }
  }
  flush(); // the trailing partial chunk
  if (lastScanned !== null) cursor?.write(lastScanned);
  return counts;
}

function progressCursor(cfg, sourceId, limit) {
  return limit !== null && cfg.captureProgressDir
    ? createCaptureCursor(cfg.captureProgressDir, `${process.env.BRAIN_SCHEMA || "public"}:${sourceId}`)
    : null;
}

function candidateQueue(candidates, cursor) {
  if (!cursor) return candidates;
  const entries = [...candidates].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const after = cursor.read();
  if (after === null) return entries;
  const next = entries.findIndex(([id]) => id > after);
  return next < 0 ? entries : [...entries.slice(next), ...entries.slice(0, next)];
}

function printSummary(label, counts) {
  // Never silent: every skip class is reported, every run, counts only --
  // no excluded content or names ever appear in this output.
  console.log(
    [
      `ingest-sessions summary (${label})`,
      `  scanned          ${counts.scanned}`,
      `  attempted        ${counts.attempted}`,
      `  deferred         ${counts.deferred} files not examined after reaching the limit`,
      `  ingested         ${counts.ingested} (${counts.evidenceRows} evidence rows)`,
      `  already ingested ${counts.alreadyIngested}`,
      `  not settled yet  ${counts.notSettled}`,
      `  allowlist skips  ${counts.allowlistSkipped}`,
      `  excluded         ${counts.excluded}`,
      `  no tony turns    ${counts.noTonyTurns}`,
      `  unparseable      ${counts.unparseable}`,
      `  failed           ${counts.failed}`,
    ].join("\n"),
  );
}

export async function runSessionCapture(cfg, {
  claude = processClaudeSessions, codex = processCodexSessions, onError = logCaptureFailure,
} = {}) {
  const settledBefore = Date.now() - cfg.settledHours * 3600 * 1000;
  const capture_sources = {}, failed_sources = [];
  for (const [source, capture] of [["claude", claude], ["codex", codex]]) {
    try {
      const counts = await capture(cfg, settledBefore);
      capture_sources[source] = counts;
      if (counts.failed > 0) failed_sources.push(source);
    } catch (error) {
      failed_sources.push(source);
      try { onError(source, error); } catch { /* The result still records the failed source. */ }
    }
  }
  const ok = failed_sources.length === 0;
  return { ok, capture_sources, failed_sources,
    ...(!ok ? { error: { code: "unavailable", message: "Some sessions did not save; completed sessions remain saved." } } : {}) };
}

function validSessionLimit(limit) {
  if (limit !== null && (!Number.isSafeInteger(limit) || limit <= 0)) {
    throw Object.assign(new Error("The session limit must be a positive integer."), { code: "invalid" });
  }
  return limit;
}

function parseCaptureArgs(args) {
  if (args.length === 0) return { limit: null };
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return { help: true };
  if (args.length === 2 && args[0] === "--limit" && /^\d+$/.test(args[1])) {
    return { limit: validSessionLimit(Number(args[1])) };
  }
  throw Object.assign(new Error("Unknown session capture option or invalid limit."), { code: "invalid" });
}

async function main() {
  const options = parseCaptureArgs(process.argv.slice(2));
  if (options.help) {
    const help = { state: "help", commands: ["Run without arguments to capture settled sessions from configured sources.",
      "--limit N attempts at most N sessions per source, leaving the rest for a later run."],
      note: "Capture uses the configured allowlist and source exclusions. Failed saves return a nonzero exit status." };
    console.log(JSON.stringify(help, null, 2));
    return help;
  }
  await recordTraceInput({ limit: options.limit });
  const releaseLock = acquireIngestLock();
  try {
    const cfg = { ...loadConfig(), sessionLimit: options.limit };
    const result = await runSessionCapture(cfg);
    for (const [source, counts] of Object.entries(result.capture_sources)) {
      printSummary(source === "claude" ? cfg.sourceLabel : cfg.codexSourceLabel, counts);
    }
    if (!result.ok) process.exitCode = 1;
    return result;
  } finally {
    releaseLock();
  }
}

// Only ingest when run directly; importing for tests must not (brain.mjs pattern).
if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnvLocal();
  const operation = ["--help", "-h"].includes(process.argv[2]) ? "help" : "session_capture";
  runTracedCli("ingest_cli", operation, process.argv.slice(2), main).catch(error => {
    logCaptureFailure("startup", error);
    process.exitCode = 1;
  });
}
