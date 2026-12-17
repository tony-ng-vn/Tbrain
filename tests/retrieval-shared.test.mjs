import test from "node:test";
import assert from "node:assert/strict";
import { fuseRrf, rrfContribution, denseRanks } from "../scripts/lib/retrieval/fuse.mjs";
import { parseQueryFeatures, laneWeights } from "../scripts/lib/retrieval/features.mjs";
import { parseDateRange } from "../scripts/lib/retrieval/dates.mjs";
import { retrievalDefaults } from "../scripts/lib/retrieval/config.mjs";
const EPS = 1e-12;

test("fuseRrf sums weight/(k+rank) across lanes", () => {
  const laneResults = {
    and: [{ key: 10, rank: 1 }, { key: 20, rank: 2 }, { key: 30, rank: 3 }],
    or: [{ key: 20, rank: 1 }, { key: 10, rank: 2 }, { key: 40, rank: 3 }],
    trigram: [{ key: 30, rank: 1 }, { key: 10, rank: 2 }, { key: 20, rank: 3 }, { key: 50, rank: 4 }],
  };
  const weights = { and: 1, or: 0.6, trigram: 1 };
  const rrfK = { and: 60, or: 60, trigram: 60 };
  const expected = {
    10: 1 / 61 + 0.6 / 62 + 1 / 62,
    20: 1 / 62 + 0.6 / 61 + 1 / 63,
    30: 1 / 63 + 1 / 61,
    40: 0.6 / 63,
    50: 1 / 64,
  };

  const fused = fuseRrf(laneResults, weights, rrfK);
  for (const [key, want] of Object.entries(expected)) {
    assert.ok(Math.abs(fused.get(Number(key)).rrf - want) < EPS, `key ${key}`);
  }
  assert.equal(fused.get(10).laneRanks.or, 2);
  assert.equal(rrfContribution(1, 60, 1), 1 / 61);
});

test("a lane weighted 0 contributes nothing and admits nothing", () => {
  const fused = fuseRrf({ trigram: [{ key: "a", rank: 1 }] }, { trigram: 0 }, {});
  assert.equal(fused.size, 0, "a zero-weight lane must not put a row into the candidate set");
});

test("dense ranks: rows with the same lane score share a rank", () => {
  const ranks = denseRanks([{ s: 9 }, { s: 9 }, { s: 4 }], (r) => r.s).map((e) => e.rank);
  assert.deepEqual(ranks, [1, 1, 2]);
});

test("a month needs an explicit date context", () => {
  // "we may ship it" is not a date filter. It is the verb "may".
  assert.deepEqual(parseDateRange("what did we may do about it", retrievalDefaults), { from: null, to: null });
  assert.deepEqual(parseDateRange("what did i say in july 2026", retrievalDefaults), {
    from: "2026-07-01",
    to: "2026-08-01",
  });
});

test("product weighting: a typo query up-weights trigram, a long query keeps both text lanes", () => {
  const vocab = { totalDocs: 451, df: new Map([["kayak", 2], ["stair", 3]]) };
  const profile = { weighting: "query-dependent" };

  const typo = parseQueryFeatures("tangerin kayk velvt stares", vocab, retrievalDefaults);
  assert.equal(typo.typoSuspect, true);
  assert.ok(laneWeights(typo, profile, retrievalDefaults).trigram > 1);

  // Nine terms, most of them absent from the vocabulary: reworded, not mistyped.
  const para = parseQueryFeatures(
    "how much did the cost of my apartment increase",
    vocab,
    retrievalDefaults,
  );
  assert.equal(para.typoSuspect, false, "a nine-term question is too long to be a typo");

  const weights = laneWeights(
    parseQueryFeatures("could somebody remind me what the arrangement about the porch swing was", vocab, retrievalDefaults),
    profile,
    retrievalDefaults,
  );
  assert.ok(weights.and > 0 && weights.or > 0);
  assert.equal(weights.trigram, 0);
});

test("the rare-term floor is reachable at brain scale", () => {
  // maxIdf can never exceed ln(totalDocs), so a floor above that is dead code.
  assert.ok(retrievalDefaults.weighting.rareIdfFloor < Math.log(451));
  const vocab = { totalDocs: 451, df: new Map([["walnut", 2], ["desk", 40]]) };
  const qf = parseQueryFeatures("walnut desk", vocab, retrievalDefaults);
  assert.deepEqual(qf.rareTerms, ["walnut"]);
  assert.ok(laneWeights(qf, { weighting: "query-dependent" }, retrievalDefaults).and > 1);
});
