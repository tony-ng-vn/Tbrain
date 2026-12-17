import test from "node:test";
import assert from "node:assert/strict";
import { connectionTargets } from "../lib/connection-targets.ts";

const nodes = Array.from({ length: 10001 }, (_, i) => ({
  id: String(i), title: i < 2 ? "Ha\u0300 No\u0323\u0302i" : "Story " + i, type: i === 99 ? "quote" : "note",
}));

test("bounded target pages reach all nodes and preserve duplicate titles and order", () => {
  const all = [];
  let more = true;
  for (let i = 0; more && i < nodes.length; i++) {
    const result = connectionTargets(nodes, "", i);
    assert.ok(result.items.length > 0 && result.items.length <= 50);
    all.push(...result.items);
    more = result.more;
  }
  assert.deepEqual(all, nodes);
  assert.deepEqual(connectionTargets(nodes, " H\u00c0 N\u1ed8I ", 0).items, nodes.slice(0, 2));
  assert.deepEqual(connectionTargets(nodes, "quote", 0).items, [nodes[99]]);
  assert.deepEqual(connectionTargets(nodes, "story 10000", 0).items, [nodes.at(-1)]);
  assert.deepEqual(connectionTargets(nodes, "missing", 0).items, []);
});

test("a refresh preserves an explicit selection even if the current page shifts", () => {
  const selected = nodes[49];
  const shifted = connectionTargets([{ id: "new", title: "new", type: "" }, ...nodes], "", 0, selected.id);
  assert.ok(shifted.items.includes(selected));
  assert.ok(!connectionTargets(nodes.slice(50), "", 0, selected.id).items.includes(selected));
});
