export type BrainNode = {
  id: string;
  type: string;
  title: string;
  body: string;
  // Snapshots carry a body preview and revision. Saved and full nodes have raw.
  raw?: string;
  revision?: string;
  created_at: string;
  x?: number;
  y?: number;
};

export type BrainEdge = {
  id: string;
  // The force simulation replaces id strings with node objects once it takes over.
  source: string | BrainNode;
  target: string | BrainNode;
  why: string;
  // Only truncated reasons need these fields.
  revision?: string | null;
  conflict?: boolean | null;
  created_at: string;
};
