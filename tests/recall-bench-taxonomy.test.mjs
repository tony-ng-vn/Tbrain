// Oracle signals contain only lanes within the configured depth. A global
// vector rank of 40,000 is still a miss even though it is non-null.
import test from "node:test";
import assert from "node:assert/strict";
import { classifyFailure } from "../experiments/recall-bench/bench-recall.mjs";

function classifyMiss(lanes, oracleSolvingLanes) {
  const target = { id: 55 };
  return classifyFailure({
    qf: {}, targetId: target.id, targetMemory: target,
    result: { hits: [], lanes },
    profile: { lanes: Object.keys(lanes), filters: false, rerank: false },
    distractorIds: [], memoriesById: new Map([[target.id, target]]),
    oracleSolvingLanes,
  });
}

test("both naive and fixed RRF profiles omit the solving trigram lane", () => {
  for (const lanes of [{ vector: [101, 102, 103] }, { and: [], or: [201], vector: [301] }]) {
    const { cause, detail } = classifyMiss(lanes, ["trigram"]);
    assert.equal(cause, "lost_in_fusion");
    assert.match(detail, /trigram/);
    assert.match(detail, /omits/);
  }
});

test("an empty oracle signal list means no lane retrieved the target at depth", () => {
  const miss = classifyMiss({ and: [], or: [], vector: [301], trigram: [] }, []);
  assert.equal(miss.cause, "not_retrieved");
  assert.match(miss.detail, /certificate promised otherwise/);
  assert.equal(classifyMiss({ and: [], or: [], vector: [] }, []).cause, "not_retrieved");
});

test("an unverified corpus defaults to a retrieval miss", () => {
  assert.equal(classifyMiss({ vector: [301] }, undefined).cause, "not_retrieved");
});

test("fusion can drop a target even when all solving lanes are present", () => {
  const miss = classifyMiss({ and: [], or: [], vector: [], trigram: [] }, ["and"]);
  assert.equal(miss.cause, "lost_in_fusion");
  assert.doesNotMatch(miss.detail, /omits/);
});
