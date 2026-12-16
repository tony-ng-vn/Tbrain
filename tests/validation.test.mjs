import test from "node:test";
import assert from "node:assert/strict";
import { validateNodeInput } from "../lib/validation.ts";

const base = { title: "First job", raw: "  spaces and typos kepy  " };
function valid(changes) {
  const result = validateNodeInput({ ...base, ...changes }, new Date("2026-08-06T12:00:00-07:00"));
  assert.equal(result.ok, true, result.error);
  return result.value;
}

test("nodes preserve exact text, default readable to raw and trim only metadata", () => {
  assert.deepEqual(valid({ type: "story" }).connections, []);
  assert.equal(valid().type, "");
  for (const body of [undefined, "   ", "a readable"]) {
    const node = valid({ body });
    assert.equal(node.raw, base.raw);
    assert.equal(node.body, body?.trim() ? body : base.raw);
  }
  const linked = valid({ type: " lesson ", title: " Ship early ", connections: [{ targetId: " abc ", why: " it follows " }] });
  assert.equal(linked.type, "lesson");
  assert.equal(linked.title, "Ship early");
  assert.deepEqual(linked.connections, [{ targetId: "abc", why: " it follows " }]);
  const goal = valid({ type: "startup", title: "Stripe Atlas offer", raw: "I can use this offer until Aug 5 2027." });
  assert.equal(goal.deadlineAt, "2027-08-06T06:59:59.999Z");
  assert.equal(goal.deadlineOrigin, "derived");
});

test("nodes require titles and raw words and each connection needs a target and why", () => {
  for (const [input, reason] of [
    [null, /object/], [{ ...base, title: " " }, /title/], [{ title: "Missing raw" }, /raw/], [{ ...base, raw: "   " }, /raw/],
    [{ ...base, connections: [{ targetId: "abc", why: "   " }] }, /why/],
    [{ ...base, connections: [{ why: "because" }] }, /target/],
  ]) {
    const result = validateNodeInput(input);
    assert.equal(result.ok, false);
    assert.match(result.error, reason);
  }
});
