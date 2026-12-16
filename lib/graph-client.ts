import type { BrainEdge, BrainNode } from "@/components/types";

export type GraphData = { nodes: BrainNode[]; edges: BrainEdge[] };

export async function fetchGraphData(fetchImpl: typeof fetch = fetch): Promise<GraphData> {
  const res = await fetchImpl("/api/graph", { cache: "no-store" });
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
  return data as GraphData;
}

export type SavedNode = { node: BrainNode; edges: BrainEdge[] };

export async function saveNode(input: unknown): Promise<SavedNode> {
  const response = await fetch("/api/nodes", {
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

type Connection = { edge: BrainEdge; other: BrainNode | undefined };

type Lookup = { get(id: string): Connection[] | undefined };
const indexes = new WeakMap<BrainNode[], WeakMap<BrainEdge[], Lookup>>();

// The panel unmounts on close. Reuse the index only while both graph arrays survive.
export function indexConnections(nodes: BrainNode[], edges: BrainEdge[]): Lookup {
  let graphs = indexes.get(nodes);
  if (!graphs) indexes.set(nodes, graphs = new WeakMap());
  const cached = graphs.get(edges);
  if (cached) return cached;

  // Keep one list of edge references per endpoint. Resolve neighbors only for opened nodes.
  const byId = new Map<string, { node?: BrainNode; links: BrainEdge[] }>();
  for (const node of nodes) byId.set(node.id, { node, links: [] });
  function endpoint(id: string) {
    let row = byId.get(id);
    if (!row) byId.set(id, row = { links: [] });
    return row;
  }
  const idOf = (end: BrainEdge["source"]) => typeof end === "string" ? end : end.id;
  for (const edge of edges) {
    const a = endpoint(idOf(edge.source)), b = endpoint(idOf(edge.target));
    a.links.push(edge);
    if (a !== b) b.links.push(edge);
  }
  const opened = new Map<string, Connection[]>();
  function resolve(id: string) {
    const links = byId.get(id)?.links;
    if (!links?.length) return;
    const list = links.map(edge => {
      const source = idOf(edge.source);
      return { edge, other: byId.get(source === id ? idOf(edge.target) : source)?.node };
    });
    opened.set(id, list);
    return list;
  }
  const index = { get: (id: string) => opened.get(id) ?? resolve(id) };
  graphs.set(edges, index);
  return index;
}

// Compare only server fields. The map mutates its nodes with simulation state
// and resolves endpoints on private copies of the links.
export function reuseGraph(previous: GraphData, next: GraphData): GraphData {
  const sameNodes = previous.nodes.length === next.nodes.length && next.nodes.every((n, i) => {
    const old = previous.nodes[i];
    return old.id === n.id && old.title === n.title && old.type === n.type &&
      old.raw === n.raw && old.body === n.body && old.created_at === n.created_at;
  });
  const sameEdges = previous.edges.length === next.edges.length && next.edges.every((e, i) => {
    const old = previous.edges[i];
    return old.id === e.id && old.source === e.source && old.target === e.target &&
      old.why === e.why && old.created_at === e.created_at;
  });
  if (sameNodes && sameEdges) return previous;
  return { nodes: sameNodes ? previous.nodes : next.nodes, edges: sameEdges ? previous.edges : next.edges };
}
