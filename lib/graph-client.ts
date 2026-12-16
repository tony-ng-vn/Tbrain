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

type Connection = { edge: BrainEdge; other: BrainNode | undefined };

export function indexConnections(nodes: BrainNode[], edges: BrainEdge[]) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const index = new Map<string, Connection[]>();
  function append(id: string, other: string, edge: BrainEdge) {
    const list = index.get(id);
    const item = { edge, other: byId.get(other) };
    if (list) list.push(item);
    else index.set(id, [item]);
  }
  for (const edge of edges) {
    const source = typeof edge.source === "string" ? edge.source : edge.source.id;
    const target = typeof edge.target === "string" ? edge.target : edge.target.id;
    append(source, target, edge);
    if (target !== source) append(target, source, edge);
  }
  return index;
}
