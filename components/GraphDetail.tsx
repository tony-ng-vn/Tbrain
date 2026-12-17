"use client";

import { useEffect, useState } from "react";
import { fetchGraphDetail, type Detail } from "@/lib/graph-client";
import type { BrainEdge } from "@/components/types";

// A different selection or revision must never display a previous response,
// even for the render between a selection change and the next effect.
export function GraphDetail<K extends keyof Detail>({ kind, id, revision, children }: {
  kind: K;
  id: string;
  revision: string;
  children: (detail: Detail[K]) => React.ReactNode;
}) {
  const [result, setResult] = useState<{
    id: string; revision: string; data?: Detail[K]; error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fetchGraphDetail(kind, id, revision, signal).then(data => {
      if (!signal.aborted) setResult({ id, revision, data });
    }).catch(() => {
      if (!signal.aborted) setResult({ id, revision, error: "Could not load current details. Reload the graph." });
    });
    return () => controller.abort();
  }, [kind, id, revision]);

  if (result?.id !== id || result.revision !== revision) return <span role="status">Loading...</span>;
  if (!result.data) return <span role="alert">{result.error}</span>;
  return children(result.data);
}

export function FullReason({ edge }: { edge: BrainEdge }) {
  if (!edge.revision) return edge.why;
  return (
    <GraphDetail kind="edge" id={edge.id} revision={edge.revision}>
      {detail => detail.why}
    </GraphDetail>
  );
}
