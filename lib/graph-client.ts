import type { BrainEdge, BrainNode } from "@/components/types";

export type GraphData = { nodes: BrainNode[]; edges: BrainEdge[] };

const validators = new WeakMap<GraphData, string>();

export async function fetchGraphData(fetchImpl: typeof fetch = fetch, previous?: GraphData, preview = true): Promise<GraphData> {
  const tag = previous && validators.get(previous);
  const res = await fetchImpl("/api/graph", {
    cache: "no-store",
    headers: { ...(preview && { "X-Tbrain-View": "preview" }), ...(tag && { "If-None-Match": tag, "X-Tbrain-Since": tag }) },
  });
  if (res.status === 304 && tag && previous) return previous;
  const data: unknown = await res.json();
  if (!res.ok) {
    const message = data && typeof data === "object" && "error" in data && typeof data.error === "string"
      ? data.error
      : `request failed (${res.status})`;
    throw new Error(message);
  }
  if (!data || typeof data !== "object" || !("nodes" in data) || !("edges" in data)
      || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
    throw new Error("invalid graph response");
  }
  // A partial snapshot without detail versions cannot safely be expanded.
  if (res.headers?.get("x-tbrain-view") === "preview" &&
      (data.nodes.some(node => !node.revision && typeof node.raw !== "string") ||
       data.edges.some(edge => edge.conflict != null && !edge.revision))) {
    if (preview) return fetchGraphData(fetchImpl, undefined, false);
    throw new Error("incomplete graph response");
  }
  let next = res.headers?.get("etag");
  let graph = data as GraphData;
  if ("from" in data || "to" in data) {
    if (!previous || !tag || !("from" in data) || data.from !== tag ||
        !("to" in data) || typeof data.to !== "string" || !data.to) {
      if (previous) return fetchGraphData(fetchImpl);
      throw new Error("invalid graph base");
    }
    next = data.to;
    graph = {
      nodes: graph.nodes.length ? previous.nodes.concat(graph.nodes) : previous.nodes,
      edges: graph.edges.length ? previous.edges.concat(graph.edges) : previous.edges,
    };
  }
  if (next) validators.set(graph, next);
  return graph;
}

export type Detail = { node: { raw: string; body: string }; edge: { why: string } };

export async function fetchGraphDetail<K extends keyof Detail>(
  kind: K, id: string, revision: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch,
) {
  const response = await fetchImpl(`/api/graph?${kind}=${encodeURIComponent(id)}`, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Could not read details. Try reloading the graph.");
  const row = await response.json();
  if (row?.id !== id || row.revision !== revision) throw new Error("Details changed. Reload the graph.");
  const valid = kind === "node"
    ? typeof row.body === "string" && typeof row.raw === "string"
    : typeof row.why === "string";
  if (!valid) throw new Error("Incomplete details.");
  return row as Detail[K];
}

export type SavedNode = { node: BrainNode; edges: BrainEdge[] };

export async function verifiedPost(url:string, init:RequestInit) {
  const headers=new Headers(init.headers);
  headers.set("X-Tbrain-Reference",new Date().toISOString());
  const response=await fetch(url,{...init,headers});
  if(response.status!==428) return response;
  const {options}=await response.clone().json();
  if(!options) return response;
  const key=await navigator.credentials.get({
    publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(options)
  }) as PublicKeyCredential;
  headers.set("X-Tbrain-Passkey",JSON.stringify({challenge:options.challenge,response:key.toJSON()}));
  return fetch(url,{...init,headers});
}

export async function saveNode(input: unknown): Promise<SavedNode> {
  const response = await verifiedPost("/api/nodes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `request failed (${response.status})`);
  if (!data?.node?.id || !Array.isArray(data.edges)) throw new Error("invalid save response");
  return data;
}

// A focus refresh can observe the commit before the POST returns.
// Its node and edge queries can see different snapshots.
export function addSavedNode({ nodes, edges }: GraphData, saved: SavedNode): GraphData {
  const added = new Map(saved.edges.map(e => [e.id, e]));
  if (added.size) for (const edge of edges) added.delete(edge.id);
  return {
    nodes: nodes.some(n => n.id === saved.node.id) ? nodes : [...nodes, saved.node],
    edges: added.size ? [...edges, ...added.values()] : edges,
  };
}

const indexes = new WeakMap<BrainNode[], WeakMap<BrainEdge[], ReturnType<typeof buildIndex>>>();

// The panel unmounts on close. Reuse the index only while both graph arrays survive.
export function indexConnections(nodes: BrainNode[], edges: BrainEdge[]) {
  let graphs = indexes.get(nodes);
  if (!graphs) indexes.set(nodes, graphs = new WeakMap());
  let index = graphs.get(edges);
  if (!index) graphs.set(edges, index = buildIndex(nodes, edges));
  return index;
}

const idOf = (end: BrainEdge["source"]) => typeof end === "string" ? end : end.id;
// Only the approved prefix used by recall denotes an explicit contradiction.
const contradiction = (edge: BrainEdge) =>
  idOf(edge.source) !== idOf(edge.target) && (edge.conflict ?? /^\s*contradicts\s*:\s*\S/i.test(edge.why));

function buildIndex(nodes: BrainNode[], edges: BrainEdge[]) {
  type Row = { node?: BrainNode; links: BrainEdge[]; conflicts?: BrainEdge[] };
  const byId = new Map<string, Row>();
  for (const node of nodes) byId.set(node.id, { node, links: [] });
  function add(id: string, edge: BrainEdge, conflict: boolean) {
    let row = byId.get(id);
    if (!row) byId.set(id, row = { links: [] });
    row.links.push(edge);
    if (conflict) (row.conflicts ??= []).push(edge);
  }
  // Both lists keep snapshot order, including parallel links. Count loops once.
  for (const edge of edges) {
    const a = idOf(edge.source), b = idOf(edge.target), conflict = contradiction(edge);
    add(a, edge, conflict);
    if (a !== b) add(b, edge, conflict);
  }
  function page(id: string, requested = 0, onlyConflicts = false) {
    const row = byId.get(id);
    const total = row?.links.length ?? 0, conflicts = row?.conflicts?.length ?? 0;
    const links = (onlyConflicts ? row?.conflicts : row?.links) ?? [];
    const size = 10;
    const number = Math.max(0, Math.min(Math.floor(requested) || 0, Math.ceil(links.length / size) - 1));
    const start = number * size;
    const items = links.slice(start, start + size).map(edge => {
      const a = idOf(edge.source), b = idOf(edge.target);
      const direction = a !== id ? "From" : b === id ? "Self" : "To";
      return { edge, other: byId.get(a === id ? b : a)?.node, direction, conflict: contradiction(edge) };
    });
    return { items, total, conflicts, number, start, count: links.length, partial: items.length < links.length };
  }
  return { page };
}

// Compare only server fields. The map mutates its nodes with simulation state
// and resolves endpoints on private copies of the links.
export function reuseGraph(previous: GraphData, next: GraphData): GraphData {
  const sameNodes = previous.nodes === next.nodes || previous.nodes.length === next.nodes.length && next.nodes.every((n, i) => {
    const old = previous.nodes[i];
    return old.id === n.id && old.title === n.title && old.type === n.type &&
      old.raw === n.raw && old.revision === n.revision && old.body === n.body && old.created_at === n.created_at;
  });
  const sameEdges = previous.edges === next.edges || previous.edges.length === next.edges.length && next.edges.every((e, i) => {
    const old = previous.edges[i];
    return old.id === e.id && old.source === e.source && old.target === e.target &&
      old.why === e.why && old.revision === e.revision && old.conflict === e.conflict && old.created_at === e.created_at;
  });
  if (sameNodes && sameEdges) return previous;
  return { nodes: sameNodes ? previous.nodes : next.nodes, edges: sameEdges ? previous.edges : next.edges };
}
