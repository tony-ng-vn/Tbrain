export type BrainNode = {
  id: string;
  type: string;
  title: string;
  body: string;
  // Truncated stories carry a body preview and revision. Full nodes have raw.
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
  revision?: string;
  conflict?: boolean;
  created_at: string;
};
