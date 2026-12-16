// Test-only replay. Never pass a query, passage, title, or full vector to Rust.
import { after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { legacyEvidenceProvenance } from "../../scripts/lib/evidence-provenance.mjs";
import { recall as authoritative } from "../../scripts/recall.mjs";

const enabled = process.env.TBRAIN_RANK_SHADOW === "1";
const frames = [];
const fingerprint = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const timestamp = at => at instanceof Date ? at.toISOString() : at ?? null;
function row(c) {
  const a = c.archive, m = a?.message, r = c.row;
  const legacy = legacyEvidenceProvenance(r);
  const group = a?.source_id ? a.source_id + ":" + a.source_key : legacy.observation_group;
  return {
    id: c.key, rrf: c.rrf, exact: Boolean(c.exactTitle), lexical: c.strongLex, sim: c.sim,
    cosine: c.cosine ?? 0, rare: c.rareHit, title: Boolean(c.features?.titleHit), date: c.features?.dateFit ?? 0,
    observation: m?.id ? fingerprint([a.source_id, a.source_key, m, c.row.quote]) : null,
    correction: a?.relation_kind === "correction", links: a?.correction_ids ?? [],
    incomplete: !!a && (!m || !!a.corrections_truncated),
    provenance: c.layer === "node" ? null : [r.source_id, r.episode_id, a?.archive_id ?? null,
      a?.revision ?? null, a?.ordinal ?? null, m?.role ?? legacy.role, timestamp(a ? m?.at : r.occurred_at),
      m?.fidelity ?? legacy.fidelity, fingerprint([group, a ? m?.speaker : r.speaker]),
      timestamp(r.source_occurred_at), timestamp(r.source_occurred_until)],
  };
}

export async function recall(question, options) {
  if (!enabled || options.schema !== "brain_dev" || !options.client) return authoritative(question, options);
  let frame;
  const result = await authoritative(question, { ...options, inspectRanking({ inputs, edges, candidates, elapsed }) {
    frame = {
      input: { rows: inputs.map(row), edges: edges?.filter(e => e.in_scope !== false && /^\s*contradicts\s*:\s*\S/i.test(e.why))
        .map(e => ["node:" + e.source, "node:" + e.target]) ?? null },
      candidates: candidates.map(c => c.key), elapsed,
    };
  } });
  assert.ok(frame, "synthetic recall must supply real ranking inputs");
  frames.push({ ...frame, state: result.state, incomplete: !!result.counterevidence_incomplete,
    order: result.hits.map(h => h.layer + ":" + (h.node_id ?? h.provenance.evidence_id)),
    corrections: result.hits.map(h => (h.correction_reads ?? []).map(r => r.arguments.id)),
    provenance: result.hits.map(h => h.layer === "node" ? null :
      [h.provenance.source_id, h.provenance.episode_id, h.provenance.archive_id ?? null, h.revision ?? null,
        h.provenance.ordinal ?? null, h.role, timestamp(h.provenance.occurred_at), h.fidelity,
        fingerprint([h.observation_group, h.speaker]), timestamp(h.provenance.source_occurred_at),
        timestamp(h.provenance.source_occurred_until)]),
  });
  return result;
}

if (enabled) after(() => {
  assert.ok(frames.length);
  const output = JSON.parse(execFileSync("cargo", ["run", "--quiet", "--locked", "--offline", "--release", "--example", "rank-shadow"], {
    input: JSON.stringify(frames.map(f => f.input)), encoding: "utf8", timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  }));
  assert.equal(output.length, frames.length);
  const mismatches = {};
  for (const field of ["candidates", "order", "state", "incomplete", "corrections", "provenance"]) {
    mismatches[field] = output.filter((result, i) => !isDeepStrictEqual(result[field], frames[i][field])).length;
  }
  const p95 = list => Math.round(list.map(r => r.elapsed).sort((a, b) => a - b)[Math.ceil(list.length * 0.95) - 1]);
  console.log(JSON.stringify({ frames: frames.length, mismatches, nodeP95us: p95(frames), rustP95us: p95(output) }));
  assert.ok(Object.values(mismatches).every(n => n === 0), "Rust shadow diverged from Node");
});
