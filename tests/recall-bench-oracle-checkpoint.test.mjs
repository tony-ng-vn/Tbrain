// The checkpoint identity covers both text and targets. Compute it independently
// of the loader so changes to its on-disk format surface on resume.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { verifyOracle } from "../experiments/recall-bench/load.mjs";
import { config } from "../experiments/recall-bench/config.mjs";
import { tempDirectory } from "./helpers/temp-directory.mjs";

function makeQuery(qid, text, target) {
  return {
    qid, split: "dev", family: "rare_token", text, targets: [target],
    declared_filters: { date_from: null, date_to: null, people: [] },
    certificate: { solvable: true, signals: [], pending_lanes: ["vector"] },
    diagnostics: { distractor_ids: [], difficulty: 1, repair_round: 0 },
  };
}

const tier = { schema: "test_schema", vector: "real", laneDepth: 10, dims: 2 };
const vectors = new Float32Array([0.1, 0.2, 0.3, 0.4]);

function verify(client, dev, options = {}) {
  return verifyOracle(client, tier, {
    dev, test: [], vectors: vectors.subarray(0, dev.length * tier.dims), dims: tier.dims,
    cfg: config, repairRounds: 0, ...options,
  });
}

async function resume(t, { text = "hello world", targets = [101], tail = "", second = false } = {}) {
  const checkpointPath = join(tempDirectory(t), "oracle-progress.jsonl");
  const entry = {
    qid: "q1", family: "rare_token",
    textHash: createHash("sha256").update(JSON.stringify({ text, targets })).digest("hex"),
    laneRanks: { and: 1, or: null, trigram: null, vector: 2 },
  };
  await writeFile(checkpointPath, JSON.stringify(entry) + "\n" + tail);
  const queries = [makeQuery("q1", "hello world", 101)];
  if (second) queries.push(makeQuery("q2", "goodbye world", 102));
  const query = t.mock.fn(async () => ({
    rows: [{ and_rank: 5, or_rank: null, trg_rank: null, vector_rank: 20 }],
  }));
  const result = await verify({ query }, queries, { checkpointPath });
  assert.equal(query.mock.callCount(), 1, "exactly one query needs a measurement");
  return { result, checkpointPath };
}

test("matching checkpoints skip measurement and append only the new query", async (t) => {
  const { result, checkpointPath } = await resume(t, { second: true });
  assert.equal(result.summary.overall.n, 2);
  const lines = (await readFile(checkpointPath, "utf8")).trim().split("\n");
  assert.equal(lines.length, 2);
  const added = JSON.parse(lines[1]);
  assert.equal(added.qid, "q2");
  assert.deepEqual(added.laneRanks, { and: 5, or: null, trigram: null, vector: 20 });
});

test("a truncated trailing line leaves earlier checkpoint entries usable", async (t) => {
  await resume(t, { second: true, tail: '{"qid":"q2","family":"rare_token","textHa' });
});

test("changing either the text or the target invalidates the checkpoint", async (t) => {
  await resume(t, { text: "some other repaired text" });
  await resume(t, { targets: [999] });
});

test("a date-constrained query is measured both with and without its range, and the gate uses the filtered ranks", async () => {
  const dated = {
    ...makeQuery("d1", "the trellis and the awning in March 2019", 101),
    family: "date_filter",
    declared_filters: { date_from: "2019-03-01T00:00:00.000Z", date_to: "2019-04-01T00:00:00.000Z", people: [] },
  };

  const seen = [];
  const client = {
    query: async (sql, params) => {
      seen.push({ filtered: sql.includes("occurred_at <@"), params });
      // Unfiltered the target is buried; under its own date range it is first.
      return seen.length === 1
        ? { rows: [{ and_rank: null, or_rank: null, trg_rank: null, vector_rank: 812 }] }
        : { rows: [{ and_rank: 1, or_rank: 4, trg_rank: null, vector_rank: 2 }] };
    },
  };

  const result = await verify(client, [dated], { retargetAttempts: 0 });

  assert.equal(seen.length, 2, "a date-constrained query is measured twice: unfiltered, then filtered");
  assert.equal(seen[0].filtered, false);
  assert.equal(seen[1].filtered, true);
  assert.equal(seen[1].params.at(-1), "[2019-03-01T00:00:00.000Z,2019-04-01T00:00:00.000Z)",
    "the range is bound half-open, matching engine.mjs's rangeLiteral");

  assert.equal(result.summary.overall.bestLaneRankAt10, 1, "the gate scores the filtered ranks");
  assert.equal(result.summaryUnfiltered.overall.bestLaneRankAt10, 0, "the unfiltered ranks are reported alongside");
});

test("a query that plants no date constraint is never measured under a filter", async () => {
  const plain = makeQuery("p1", "the reference code kbz-4417", 101);
  const seen = [];
  const client = {
    query: async (sql) => {
      seen.push(sql.includes("occurred_at <@"));
      return { rows: [{ and_rank: 1, or_rank: null, trg_rank: null, vector_rank: 30 }] };
    },
  };

  await verify(client, [plain], { retargetAttempts: 0 });

  assert.deepEqual(seen, [false], "no date range in declared_filters means exactly one unfiltered measurement");
});
