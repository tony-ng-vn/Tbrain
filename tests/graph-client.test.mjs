import assert from "node:assert/strict";
import test from "node:test";
import { fetchGraphData } from "../lib/graph-client.ts";

test("graph reads bypass the browser cache and return backend data", async () => {
  let request;
  const graph = { nodes: [{ id: "node-1" }], edges: [] };
  const result = await fetchGraphData(async (...args) => {
    request = args;
    return { ok: true, json: async () => graph };
  });
  assert.deepEqual(request, ["/api/graph", { cache: "no-store" }]);
  assert.equal(result, graph);
});

test("a failed graph read rejects instead of reporting an empty graph", async () => {
  await assert.rejects(
    fetchGraphData(async () => ({ ok: false, status: 503, json: async () => ({ error: "database unavailable" }) })),
    /database unavailable/,
  );
});

test("graph lookup resolves object and string endpoints in input order with no rescan", async () => {
  const { indexConnections } = await import("../lib/graph-client.ts");
  const a = { id: "a" }, b = { id: "b" };
  const edges = [
    { source: a, target: "b" },
    { source: "b", target: a },
    { source: a, target: a },
    { source: "missing", target: "a" },
  ];
  const nodes = [a, b];
  const index = indexConnections(nodes, edges);
  const hits = index.get("a");
  assert.deepEqual(hits.map(c => c.other), [b, b, a, undefined]);
  assert.deepEqual(index.get("b").map(c => c.edge), edges.slice(0, 2));
  assert.equal(index.get("missing")[0].other, a);
  assert.equal(index.get("absent"), undefined);
  assert.equal(indexConnections(nodes, edges).get("a"), hits, "reopening reuses the same graph");
  const updated = { ...b, title: "updated" };
  assert.equal(indexConnections([a, updated], edges).get("a")[0].other, updated);
  assert.equal(indexConnections(nodes, edges.slice(1)).get("a").length, 3);
  assert.equal(indexConnections(nodes, []).get("a"), undefined);
});

test("an unchanged graph keeps simulation state but never hides edited text or reasons", async () => {
  const { reuseGraph } = await import("../lib/graph-client.ts");
  const prev = {nodes:[{ id:"a", title:"title", raw:"x", body:"y", x:42 }], edges:[{id:"e", source:"a", target:"a", why:"z"}]};
  const data = structuredClone(prev);
  delete data.nodes[0].x;
  assert.equal(reuseGraph(prev, data), prev);
  for (const key of ["raw","body","type","title","created_at","id"]) {
    const changed = structuredClone(data);
    changed.nodes[0][key] = "changed";
    assert.equal(reuseGraph(prev, changed).nodes, changed.nodes);
  }
  for (const key of ["id","source","target","why","created_at"]) {
    const changed = structuredClone(data);
    changed.edges[0][key] = "changed";
    assert.equal(reuseGraph(prev, changed).edges, changed.edges);
  }
});

test("a committed save updates the graph once even if a refresh already saw part of it", async () => {
  const { addSavedNode } = await import("../lib/graph-client.ts");
  const old = { id: "a", x: 12 }, node = { id: "b", raw: "  exact  " };
  const edges = [1, 2].map(id => ({ id, source: "b", target: "a", why: "Because " + id }));
  const saved = { node, edges };
  for (const nodes of [[old], [old, node]]) {
    for (const links of [[], edges]) {
      const graph = addSavedNode({ nodes, edges: links }, saved);
      assert.deepEqual(graph, { nodes: [old, node], edges });
      assert.equal(graph.nodes[0], old);
    }
  }
});
