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
  assert.deepEqual(request, ["/api/graph", { cache: "no-store", headers: { "X-Tbrain-View": "preview" } }]);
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
  const hits = index.page("a").items;
  assert.deepEqual(hits.map(c => c.other), [b, b, a, undefined]);
  assert.deepEqual(index.page("b").items.map(c => c.edge), edges.slice(0, 2));
  assert.equal(index.page("missing").items[0].other, a);
  assert.equal(index.page("absent").total, 0);
  assert.equal(indexConnections(nodes, edges), index, "reopening reuses the same graph");
  const updated = { ...b, title: "updated" };
  assert.equal(indexConnections([a, updated], edges).page("a").items[0].other, updated);
  assert.equal(indexConnections(nodes, edges.slice(1)).page("a").items.length, 3);
  assert.equal(indexConnections(nodes, []).page("a").total, 0);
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

test("bounded connection pages reproduce full traversal of hubs, cycles, parallel links and disconnected nodes", async () => {
  const { indexConnections } = await import("../lib/graph-client.ts");
  const nodes = ["hub", "a", "b", "alone"].map(id => ({ id }));
  const edges = Array.from({ length: 2003 }, (_, i) => ({
    id: String(i), source: "hub", target: nodes[1], why: "parallel " + i,
  }));
  edges.push(
    { id: "cycle", source: "a", target: "b", why: "not a contradiction" },
    { id: "loop", source: nodes[0], target: "hub", why: "contradicts: self" },
    { id: "blank", source: "hub", target: "missing", why: "contradicts:  " },
    { id: "conflict", source: "b", target: "hub", why: "  CoNTRADICTS : the dates differ" },
  );
  const index = indexConnections(nodes, edges);
  const end = x => typeof x === "string" ? x : x.id;
  for (const { id } of nodes) {
    const full = edges.filter(e => end(e.source) === id || end(e.target) === id);
    const seen = [];
    for (let n = 0; n < 300; n++) {
      const page = index.page(id, n);
      assert.equal(page.total, full.length);
      assert.equal(page.start, seen.length);
      assert.ok(page.items.length <= 10);
      assert.equal(page.partial, page.items.length < full.length);
      seen.push(...page.items.map(item => item.edge));
      if (seen.length === full.length) break;
    }
    assert.deepEqual(seen, full);
  }
  assert.equal(index.page("hub").conflicts, 1);
  const filtered = index.page("hub", 999, true);
  assert.equal(filtered.partial, false);
  assert.equal(filtered.start, 0);
  assert.equal(filtered.items.length, 1);
  assert.equal(filtered.items[0].edge, edges.at(-1));
  assert.equal(filtered.items[0].other, nodes[2]);
  assert.equal(filtered.items[0].direction, "From");
  assert.equal(index.page("b", 0, true).items[0].direction, "To");
  const last = index.page("hub", 999);
  assert.equal(last.items.at(-3).direction, "Self");
  assert.equal(last.items.at(-2).other, undefined);
  assert.equal(index.page("hub", -1).start, 0);
});

test("filtered pages visit only requested links even when conflicts are sparse", async () => {
  const { indexConnections } = await import("../lib/graph-client.ts");
  const visited = new Set();
  const edges = Array.from({ length: 1200 }, (_, id) => ({
    id: String(id), source: "hub", target: "other",
    get why() { visited.add(id); return id % 100 === 0 ? "contradicts: later account" : "related"; },
  }));
  const index = indexConnections([{ id: "hub" }, { id: "other" }], edges);
  visited.clear();
  const last = index.page("other", 1, true);
  assert.equal(last.conflicts, 12);
  assert.equal(last.partial, true);
  assert.deepEqual(last.items.map(item => item.edge.id), ["1000", "1100"]);
  assert.ok(last.items.every(item => item.conflict));
  assert.ok(visited.size <= 2);
  assert.deepEqual(index.page("missing", 1, true).items, []);
});

test("conditional refresh reuses only the supplied snapshot and full reads replace it", async () => {
  const initial = await fetchGraphData(async () => Response.json({ nodes: [], edges: [] }, { headers: { ETag: '"one"' } }));
  const same = await fetchGraphData(async (_, options) => {
    assert.equal(new Headers(options.headers).get("if-none-match"), '"one"');
    return new Response(null, { status: 304 });
  }, initial);
  assert.equal(same, initial);
  const changed = await fetchGraphData(async () => Response.json({ nodes: [{ id: "b" }], edges: [] }), same);
  assert.equal(changed.nodes[0].id, "b");
  await assert.rejects(fetchGraphData(async () => new Response(null, { status: 304 }), changed));
});

test("a preview is invalidated by hidden edits and never accepts mismatched details", async () => {
  const { fetchGraphDetail, reuseGraph } = await import("../lib/graph-client.ts");
  const item = { id: "a", revision: "one", body: "preview" };
  const before = { nodes: [item], edges: [] };
  const after = { nodes: [{ ...item, revision: "two" }], edges: [] };
  assert.equal(reuseGraph(before, after).nodes, after.nodes);
  const node = { ...item, body: "preview and more", raw: "  unchanged  " };
  const signal = new AbortController().signal;
  const load = data => fetchGraphDetail("node", item.id, item.revision, signal, async (url, init) => {
    assert.equal(init.cache, "no-store");
    assert.equal(init.signal, signal);
    assert.equal(url, "/api/graph?node=a");
    return Response.json(data);
  });
  assert.deepEqual(await load(node), node);
  for (const invalid of [{ ...node, revision: "two" }, { ...node, id: "b" }, item, null]) {
    await assert.rejects(load(invalid));
  }
});

test("a missing detail version triggers a fresh full read without a validator", async () => {
  const requests = [];
  const recovered = await fetchGraphData(async (_, init) => {
    requests.push(init.headers);
    if (requests.length === 1) return Response.json({ nodes: [{ id: "a" }], edges: [] },
      { headers: { "X-Tbrain-View": "preview", ETag: '"bad"' } });
    return Response.json({ nodes: [{ id: "a", raw: "original" }], edges: [] });
  });
  assert.deepEqual(requests, [{ "X-Tbrain-View": "preview" }, {}]);
  assert.equal(recovered.nodes[0].raw, "original");
});

test("changed hidden reasons invalidate an edge page and reject stale requests", async () => {
  const { fetchGraphDetail, reuseGraph } = await import("../lib/graph-client.ts");
  const item = { id: "a", revision: "one", why: "preview" };
  const before = { edges: [item], nodes: [] };
  const after = { edges: [{ ...item, revision: "two" }], nodes: [] };
  assert.equal(reuseGraph(before, after).edges, after.edges);
  const response = async () => Response.json({ ...item, why: "full reason" });
  const signal = new AbortController().signal;
  const row = await fetchGraphDetail("edge", "a", "one", signal, response);
  assert.equal(row.why, "full reason");
  await assert.rejects(fetchGraphDetail("edge", "a", "two", signal, response));
});

test("complete short rows and versioned previews can coexist in one response", async () => {
  let requests = 0;
  const graph = await fetchGraphData(async () => {
    requests++;
    return Response.json({
      nodes: [{ id: "first", raw: "same", body: "same" }, { id: "second", body: "preview", revision: "v" }],
      edges: [{ id: "edge", why: "short" }],
    }, { headers: { "X-Tbrain-View": "preview" } });
  });
  assert.equal(requests, 1);
  assert.equal(graph.nodes[0].raw, "same");
  assert.equal(graph.nodes[1].revision, "v");
});
