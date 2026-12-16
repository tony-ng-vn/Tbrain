// The hand-calculated ranks below are independent of both the benchmark SQL
// and the product fusion implementation in scripts/lib/retrieval/fuse.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { buildRetrievalSql } from "../experiments/recall-bench/engine.mjs";
import { config, resolveTier } from "../experiments/recall-bench/config.mjs";
import { recombineAndRerank } from "../experiments/recall-bench/fit-rerank.mjs";

test("the benchmark fuses raw lane ranks and resolves ties before its candidate cut", () => {
  // The first five rows match the product fixture in retrieval-shared.test.mjs.
  // Missing lanes add nothing, and the zero-weight trigram cannot change the tie.
  const ranks = [
    [10, { and: 1, or: 2, vector: 2 }],
    [20, { and: 2, or: 1, vector: 3 }],
    [30, { and: 3, vector: 1 }],
    [40, { or: 3 }],
    [50, { vector: 4 }],
    [200, { and: 5, trigram: 1 }],
    [100, { vector: 5 }],
  ];
  const wideCands = ranks.map(([id, laneRanks]) => ({ id, laneRanks, features: {} }));
  const weights = { and: 1, or: 0.6, vector: 1, trigram: 0 };
  const k = { and: 60, or: 60, vector: 60, trigram: 60 };
  const cfg = { ...config, rerank: { ...config.rerank, weights: { fused: 1 } } };
  const rank = (limit, pool = wideCands) => recombineAndRerank({ qf: {}, wideCands: pool }, weights, k, limit, cfg);
  const expected = [
    [10, 1 / 61 + 0.6 / 62 + 1 / 62],
    [20, 1 / 62 + 0.6 / 61 + 1 / 63],
    [30, 1 / 63 + 1 / 61],
    [50, 1 / 64],
    [100, 1 / 65],
    [200, 1 / 65],
    [40, 0.6 / 63],
  ];
  const ranked = rank(10);
  assert.deepEqual(ranked.map((c) => c.id), expected.map(([id]) => id));
  for (const [i, [id, score]] of expected.entries()) {
    assert.ok(Math.abs(ranked[i].rrf - score) < 1e-9, `unexpected fusion score for ${id}`);
  }
  const single = rank(1, [{ id: 7, laneRanks: { and: 1 }, features: {} }]);
  assert.equal(single[0].rrf, 1 / 61, "empty lanes add nothing");
  assert.equal(rank(5).at(-1).id, 100, "the cut keeps the lower id even before reranking");
});

const tunedSql = buildRetrievalSql(resolveTier("quality50k"), config.profiles.tuned).text;

test("the emitted fused CTE divides each lane weight by its configured rrfK plus the rank", () => {
  const branches = tunedSql.match(/\$\d+::float \/ \((\d+) \+ rnk\)/g) ?? [];
  assert.equal(branches.length, 4, `tuned runs four lanes; SQL emitted ${branches.length} fusion branches`);

  for (const lane of ["and", "or", "vector", "trigram"]) {
    const k = config.lanes.rrfK[lane];
    assert.match(
      tunedSql,
      new RegExp(`'${lane}'[^\\n]*\\$\\d+::float / \\(${k} \\+ rnk\\)`),
      `the ${lane} lane must fuse as weight / (${k} + rnk), the rrfK config says`,
    );
  }
});

test("the emitted SQL sums lane contributions per id and breaks ties by ascending id", () => {
  assert.match(tunedSql, /sum\(w\) as rrf/, "fusion sums the lane contributions");
  assert.match(tunedSql, /order by rrf desc, id/, "the fused cut must order by rrf desc then id asc");
  assert.match(tunedSql, /order by t\.rrf desc, t\.id/, "the final projection must keep that same order");
});

test("a profile's lane list decides which lanes reach fusion at all", () => {
  // naive is vector-only (section 3.4), so it must emit exactly one branch --
  // the zero-weight equivalence proved above is about weights, not lane sets.
  const naiveSql = buildRetrievalSql(resolveTier("quality50k"), config.profiles.naive).text;
  const branches = naiveSql.match(/\$\d+::float \/ \(\d+ \+ rnk\)/g) ?? [];
  assert.equal(branches.length, 1, "naive fuses the vector lane alone");
  assert.doesNotMatch(naiveSql, /and_lane/, "naive must not emit an AND lane");
});

// Postgres takes UNION column names from the first branch. Every lane
// must therefore supply both aliases when a profile uses it alone.
test("every lane's fusion branch names its own 'lane' and 'w' columns, not just the first lane in the UNION", () => {
  const tier = resolveTier("quality50k");
  const sources = { and: "and_lane", or: "or_lane", vector: "vec_lane", trigram: "trg_lane" };
  for (const [lane, source] of Object.entries(sources)) {
    const profile = { lanes: [lane], weighting: "fixed", weights: { [lane]: 1 }, filters: false, rerank: false };
    const sql = buildRetrievalSql(tier, profile).text;
    assert.match(
      sql,
      new RegExp(`'${lane}' as lane, \\$\\d+::float / \\(\\d+ \\+ rnk\\) as w from ${source}`),
      `the ${lane}-only branch must alias its own lane/w columns so 'fused as (select id, sum(w) ..., jsonb_object_agg(lane, rnk) ...)' resolves when ${lane} is the ONLY (and therefore first) branch in the UNION`,
    );
  }
});
