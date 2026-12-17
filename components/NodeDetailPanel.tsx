"use client";

import { useState } from "react";
import { colorFor } from "@/lib/node-colors";
import type { BrainEdge, BrainNode } from "@/components/types";

import { FullReason, GraphDetail } from "@/components/GraphDetail";
import { indexConnections } from "@/lib/graph-client";

// The selected-node panel, shared by the face and map views so the two can never drift.
export default function NodeDetailPanel({
  node,
  edges,
  nodes,
}: {
  node: BrainNode;
  edges: BrainEdge[];
  nodes: BrainNode[];
}) {
  const [showRaw, setShowRaw] = useState(false);
  const story = ({ body, raw }: Pick<BrainNode, "body" | "raw">) => (
    <>
      <p style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: "pre-wrap", opacity: 0.85 }}>
        {body}
      </p>
      <button style={styles.rawToggle} onClick={() => setShowRaw((v) => !v)}>
        {showRaw ? "hide the raw" : "see the raw"}
      </button>
      {showRaw && (
        <p style={styles.rawBlock}>{raw}</p>
      )}
    </>
  );

  return (
    <aside style={styles.panel}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span
          style={{
            ...styles.dot,
            background: colorFor(node.type),
            boxShadow: `0 0 8px ${colorFor(node.type)}`,
          }}
        />
        {node.type && (
          <span style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: 2, opacity: 0.6 }}>
            {node.type}
          </span>
        )}
      </div>
      <h2 style={{ fontSize: 17, margin: "10px 0 4px" }}>{node.title}</h2>
      <p style={{ fontSize: 11, opacity: 0.4, margin: 0 }}>
        {new Date(node.created_at).toLocaleDateString()}
      </p>
      {node.revision ? (
        <GraphDetail kind="node" id={node.id} revision={node.revision}>{story}</GraphDetail>
      ) : story(node)}
      <Connections key={node.id} id={node.id} index={indexConnections(nodes, edges)} />
    </aside>
  );
}

function Connections({ id, index }: { id: string; index: ReturnType<typeof indexConnections> }) {
  const [page, setPage] = useState(0);
  const [only, setOnly] = useState(false);
  const { items, total, conflicts, number, start, count, partial } = index.page(id, page, only);
  if (!total) return null;
  const end = start + items.length;
  const label = only ? "contradiction" : "connection";
  return (
    <section aria-label="Connections">
      <h3 style={styles.subhead}>Connections ({total})</h3>
      {(conflicts > 0 || only) && (
        <button style={{ ...styles.rawToggle, color: "#ffb4a8" }}
          onClick={() => { setOnly(!only); setPage(0); }}>
          {only ? "Show all connections" : "Show contradictions"} ({only ? total : conflicts})
        </button>
      )}
      <p role="status" style={{ fontSize: 12 }}>
        {partial && `${start + 1}-${end} of `}{count} {label}{count !== 1 && "s"}{partial && " (partial)"}
      </p>
      {(start > 0 || end < count) && (
        <nav aria-label="Connection pages" style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <button style={styles.rawToggle} disabled={!start} onClick={() => setPage(number - 1)}>Previous</button>
          <button style={styles.rawToggle} disabled={end === count} onClick={() => setPage(number + 1)}>Next</button>
        </nav>
      )}
      {items.map(({ edge, other, direction, conflict }) => (
        <div key={edge.id} style={styles.connection}>
          <p style={{ fontSize: 13, margin: 0, color: other ? colorFor(other.type) : undefined }}>
            {direction} {other?.title ?? "(unknown node)"}
          </p>
          <Reason edge={edge} conflict={conflict} />
        </div>
      ))}
    </section>
  );
}

function Reason({ edge, conflict }: { edge: BrainEdge; conflict: boolean }) {
  const [open, setOpen] = useState(false);
  const text = edge.why;
  const long = !!edge.revision || text.length > 240;
  return (
    <p style={{ fontSize: 12, color: conflict ? "#ffb4a8" : "#a4b3c9", margin: "4px 0 0", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
      {long && !open ? text.slice(0, 240).replace(/[\uD800-\uDBFF]$/, "") + "... " : <FullReason edge={edge} />}
      {long && <button style={styles.rawToggle} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Show less" : "Full reason"}
      </button>}
    </p>
  );
}

const styles: Record<string, React.CSSProperties> = {
  panel: {
    position: "absolute",
    zIndex: 2,
    top: 0,
    right: 0,
    width: 340,
    maxWidth: "90vw",
    height: "100vh",
    overflowY: "auto",
    padding: "24px 22px",
    background: "rgba(4, 8, 18, 0.88)",
    borderLeft: "1px solid rgba(120,150,220,0.15)",
    backdropFilter: "blur(6px)",
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: "50%",
    display: "inline-block",
  },
  subhead: {
    fontSize: 11,
    textTransform: "uppercase",
    letterSpacing: 2,
    opacity: 0.5,
    marginTop: 24,
  },
  connection: {
    overflowWrap: "anywhere",
    padding: "10px 12px",
    marginBottom: 8,
    background: "rgba(120,150,220,0.06)",
    borderRadius: 8,
  },
  rawToggle: {
    alignSelf: "flex-start",
    padding: "3px 10px",
    fontSize: 11,
    letterSpacing: 1,
    color: "#9fb4d8",
    background: "transparent",
    border: "1px solid rgba(120,150,220,0.25)",
    borderRadius: 6,
    cursor: "pointer",
  },
  rawBlock: {
    fontSize: 12.5,
    lineHeight: 1.6,
    whiteSpace: "pre-wrap",
    opacity: 0.6,
    margin: "10px 0 0",
    paddingLeft: 10,
    borderLeft: "2px solid rgba(120,150,220,0.25)",
  },
};
