// Unit tests for the clippings sweeper (Phase 5 source: share-sheet
// capture). Everything runs against temp inbox dirs with injected CLI
// deps -- no cloud writes. The DB-facing seams (ensureSource,
// listExisting, submitChunk) match ingest-sessions' test style exactly.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseClipping, renderClipping, processClippings, clippingLocator, loadClippingsConfig } from "../scripts/sweep-clippings.mjs";

test("loadClippingsConfig: env override wins, default lands in iCloud Drive", () => {
  const saved = process.env.FUZZY_BRAIN_CLIPPINGS_DIR;
  try {
    process.env.FUZZY_BRAIN_CLIPPINGS_DIR = "/somewhere/else";
    assert.equal(loadClippingsConfig().inboxDir, "/somewhere/else");
    delete process.env.FUZZY_BRAIN_CLIPPINGS_DIR;
    const cfg = loadClippingsConfig();
    assert.ok(cfg.inboxDir.includes(join("com~apple~CloudDocs", "FuzzyBrain", "inbox")));
    assert.equal(cfg.sourceKind, "clipping");
    assert.equal(cfg.sourceLabel, "share-sheet");
  } finally {
    if (saved === undefined) delete process.env.FUZZY_BRAIN_CLIPPINGS_DIR;
    else process.env.FUZZY_BRAIN_CLIPPINGS_DIR = saved;
  }
});

test("parseClipping: shapes", async (t) => {
  await t.test("a JSON clip keeps its fields", () => {
    const payload = parseClipping(
      "a.json",
      JSON.stringify({
        url: "https://example.com/post",
        title: "A post",
        selection: "the highlighted bit",
        note: "why I saved it",
        app: "Safari",
        device: "iPhone",
        captured_at: "2026-07-21T18:00:00.000Z",
      }),
    );
    assert.equal(payload.url, "https://example.com/post");
    assert.equal(payload.note, "why I saved it");
    assert.equal(payload.captured_at, "2026-07-21T18:00:00.000Z");
  });

  await t.test("a plain text clip becomes a note, verbatim", () => {
    const payload = parseClipping("thought.txt", "a raw thought, typos adn all\n");
    assert.equal(payload.note, "a raw thought, typos adn all\n");
  });

  await t.test("a .json file with broken JSON still captures as a note", () => {
    const payload = parseClipping("broken.json", "{not json");
    assert.equal(payload.note, "{not json");
  });

  await t.test("blank content is nothing to keep", () => {
    assert.equal(parseClipping("empty.txt", "   \n"), null);
    assert.equal(parseClipping("empty.json", JSON.stringify({ url: "", note: " " })), null);
  });
});

test("renderClipping: raw carries every field and span offsets are exact", () => {
  const { raw, occurred_at, evidence } = renderClipping({
    url: "https://example.com/post",
    title: "A post",
    selection: "the highlighted bit",
    note: "why I saved it",
    app: "Safari",
    device: "iPhone",
    captured_at: "2026-07-21T18:00:00.000Z",
  });
  assert.ok(raw.includes("title: A post"));
  assert.ok(raw.includes("url: https://example.com/post"));
  assert.equal(occurred_at, "2026-07-21T18:00:00.000Z");
  assert.equal(evidence.length, 2);
  for (const span of evidence) {
    assert.equal(raw.slice(span.start_offset, span.end_offset), span.quote);
    assert.equal(span.occurred_at, "2026-07-21T18:00:00.000Z");
  }
  const note = evidence.find((s) => s.speaker === "tony");
  assert.equal(note.quote, "why I saved it");
  const selection = evidence.find((s) => s.speaker === null);
  assert.equal(selection.quote, "the highlighted bit");
});

test("renderClipping: a note-only clip still renders, a link-only clip has no spans", () => {
  const noteOnly = renderClipping({ note: "just a thought", captured_at: "2026-07-21T18:00:00.000Z" });
  assert.equal(noteOnly.evidence.length, 1);
  assert.equal(noteOnly.raw.slice(noteOnly.evidence[0].start_offset, noteOnly.evidence[0].end_offset), "just a thought");
  const linkOnly = renderClipping({ url: "https://example.com", captured_at: "2026-07-21T18:00:00.000Z" });
  assert.equal(linkOnly.evidence.length, 0);
  assert.ok(linkOnly.raw.includes("https://example.com"));
});

const note = text => JSON.stringify({ note: text });
const twin = note("same clip twice"), old = note("already stored");

for (const [name, files, options, expected] of [
  ["ingests and archives with an iCloud placeholder",
    { "article.json": JSON.stringify({ url: "https://example.com", note: "keep this" }), "thought.txt": "half-formed idea",
      ".article.json.icloud": "placeholder" }, { processed: true }, { scanned: 2, ingested: 2, evidenceRows: 2 }],
  ["dedupes against the store and within a run", { "a.json": twin, "b.json": twin, "old.json": old },
    { existing: [clippingLocator(old)] }, { scanned: 3, ingested: 1, evidenceRows: 1, alreadyIngested: 2 }],
  ["keeps rejected clips for retry", { "flaky.json": note("try me again") }, { reject: true }, { failed: 1 }],
  ["keeps the whole chunk after a thrown submit",
    { "boom.json": note("kaboom"), "other.txt": "another" }, { throws: true }, { scanned: 2, failed: 2 }],
  ["honors DB exclusions", { "secret.json": note("lunch with Voldemort next week") },
    { exclusions: [{ kind: "person", value: "voldemort" }] }, { excluded: 1 }],
  ["sets blanks aside", { "empty.txt": "   \n" }, {}, { empty: 1 }],
  ["scrubs before computing offsets", { "ssn.json": note("my ssn is 123-45-6789 remember it") },
    { redacted: true }, { ingested: 1, evidenceRows: 1 }],
  ["creates a missing inbox", {}, { missing: true }, { scanned: 0 }],
]) {
  test("processClippings: " + name, t => {
    const dir = mkdtempSync(join(tmpdir(), "fuzzy-clippings-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const inboxDir = options.missing ? join(dir, "new", "inbox") : dir;
    if (options.processed) mkdirSync(join(dir, "processed"));
    for (const [file, content] of Object.entries(files)) writeFileSync(join(dir, file), content);
    const submitted = [];
    const counts = processClippings({ inboxDir, sourceKind: "clipping", sourceLabel: "share-sheet" }, {
      ensureSource() {
        assert.ok(!options.missing, "an empty inbox needs no database");
        return { id: "source-clip-1", exclusions: options.exclusions ?? [] };
      },
      listExisting(id, locators) {
        assert.equal(id, "source-clip-1");
        assert.deepEqual(new Set(locators), new Set(Object.entries(files)
          .filter(([file]) => !file.startsWith(".")).map(([, text]) => clippingLocator(text))));
        return options.existing ?? [];
      },
      submitChunk(chunk) {
        submitted.push(...chunk);
        if (options.throws) throw new Error("EPIPE");
        return chunk.map(e => options.reject
          ? { error: "connection died", source_locator: e.source_locator }
          : { id: "ep-x", source_locator: e.source_locator, evidence_count: e.evidence.length });
      },
    });
    assert.deepEqual(counts, { scanned: 1, ingested: 0, evidenceRows: 0, alreadyIngested: 0, empty: 0, excluded: 0, failed: 0, ...expected });
    assert.equal(submitted.length, counts.ingested + counts.failed);
    assert.ok(existsSync(inboxDir));
    for (const file of Object.keys(files)) {
      assert.equal(existsSync(join(inboxDir, file)), !!expected.failed || file.startsWith("."));
    }
    for (const [folder, total] of [["processed", counts.ingested + counts.alreadyIngested], ["skipped", counts.empty + counts.excluded]]) {
      const path = join(inboxDir, folder);
      assert.equal(existsSync(path) ? readdirSync(path).length : 0, total);
    }
    for (const episode of submitted) {
      assert.equal(episode.source_id, "source-clip-1");
      assert.ok(episode.occurred_at);
      assert.ok(!episode.raw.includes("123-45-6789"));
      if (options.redacted) assert.ok(episode.raw.includes("[REDACTED:ssn_pattern]"));
      for (const span of episode.evidence) {
        assert.equal(episode.raw.slice(span.start_offset, span.end_offset), span.quote);
      }
    }
  });
}
