"use client";
import { verifiedPost } from "@/lib/graph-client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import FaceView from "@/components/FaceView";
import AddNodePanel from "@/components/AddNodePanel";
import CompanionPanel from "@/components/CompanionPanel";
import { FullReason } from "@/components/GraphDetail";
import NodeDetailPanel from "@/components/NodeDetailPanel";
import type { BrainEdge, BrainNode } from "@/components/types";
import { addSavedNode, fetchGraphData, reuseGraph, type GraphData, type SavedNode } from "@/lib/graph-client";

// The initial face creates its WebGL canvas only once its asset loads in an effect.
// The map imports react-force-graph-3d, which needs a window even at import time.
const BrainMap = dynamic(() => import("@/components/BrainMap"), { ssr: false });

type Mode = "face" | "map";

// Owns the single GET /api/graph read plus the header, mode toggle, and shared
// panels; the face and map views are pure renderers of the data it hands down.
export default function BrainView({ hosted = false }: { hosted?: boolean }) {
  const [{ nodes, edges }, setGraph] = useState<GraphData>({ nodes: [], edges: [] });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("face");
  const [selectedNode, setSelectedNode] = useState<BrainNode | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<BrainEdge | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showTalk, setShowTalk] = useState(false);
  const [ingesting, setIngesting] = useState(false);
  const [ingestResult, setIngestResult] = useState<string | null>(null);
  const [ingestError, setIngestError] = useState<string | null>(null);
  const lastRead = useRef<GraphData | undefined>(undefined);
  const localChanges = useRef(false);
  const graphRequest = useRef<symbol | null>(null);

  const fetchGraph = useCallback(async () => {
    const request = graphRequest.current = Symbol();
    try {
      const data = await fetchGraphData(fetch, lastRead.current);
      if (request !== graphRequest.current) return null;
      graphRequest.current = null;
      setError(null);
      setLoaded(true);
      if (data === lastRead.current && !localChanges.current) return data.nodes;
      localChanges.current = false;
      lastRead.current = data;
      setGraph(previous => reuseGraph(previous, data));
      setSelectedNode(current => current ? data.nodes.find(n => n.id === current.id) ?? null : null);
      setSelectedEdge(current => {
        if (!current) return null;
        const edge = data.edges.find(e => e.id === current.id);
        if (!edge) return null;
        const resolve = (end: BrainEdge["source"]) =>
          typeof end === "string" ? data.nodes.find(n => n.id === end) ?? end : end;
        return { ...edge, source: resolve(edge.source), target: resolve(edge.target) };
      });
      return data.nodes;
    } catch (err) {
      if (request === graphRequest.current) {
        setLoaded(true);
        setError(err instanceof Error ? err.message : String(err));
      }
      return null;
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(fetchGraph, 0);
    return () => window.clearTimeout(timer);
  }, [fetchGraph]);

  // Nodes can also be written through the CLI or companion MCP server. Refresh
  // when Tony returns to the app so those backend writes do not leave the open
  // graph stale. Explicit no-store above also prevents a cached graph response.
  useEffect(() => {
    // A tab switch often fires both events for the same visible frame.
    let frame = 0;
    const refreshVisibleGraph = () => {
      if (document.visibilityState !== "visible" || frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        void fetchGraph();
      });
    };
    window.addEventListener("focus", refreshVisibleGraph);
    document.addEventListener("visibilitychange", refreshVisibleGraph);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("focus", refreshVisibleGraph);
      document.removeEventListener("visibilitychange", refreshVisibleGraph);
    };
  }, [fetchGraph]);

  const applySave = (saved: SavedNode) => {
    // Keep the last server snapshot as the verified base, separate from local additions.
    localChanges.current = true;
    setGraph(previous => addSavedNode(previous, saved));
    // Supersede an older read, or retry a failed or incomplete initial load.
    if (!loaded || graphRequest.current) void fetchGraph();
  };

  const clearSelection = useCallback(() => {
    setSelectedNode(null);
    setSelectedEdge(null);
  }, []);

  const dismissIngest = useCallback(() => {
    setIngestResult(null);
    setIngestError(null);
  }, []);

  const selectNode = useCallback(
    (node: BrainNode | null) => {
      setSelectedNode(node);
      setSelectedEdge(null);
      dismissIngest();
    },
    [dismissIngest],
  );

  const selectEdge = useCallback(
    (edge: BrainEdge) => {
      setSelectedEdge(edge);
      setSelectedNode(null);
      dismissIngest();
    },
    [dismissIngest],
  );

  const switchMode = (next: Mode) => {
    setMode(next);
    clearSelection();
  };

  const runIngest = async (file?: File) => {
    setShowAdd(false);
    setShowTalk(false);
    clearSelection();
    setIngesting(true);
    setIngestResult(null);
    setIngestError(null);
    try {
      if (file && file.size > 4 * 1024 * 1024) throw new Error("Transfers must be 4 MiB or smaller.");
      const body = await file?.text();
      if (body !== undefined) {
        const transfer = JSON.parse(body);
        if (transfer?.format !== "tbrain.transfer.v1" || !Array.isArray(transfer.messages)) {
          throw new Error("Choose a Tbrain transfer JSON file.");
        }
        if (!window.confirm("Archive " + transfer.messages.length + " messages from " + file?.name +
          " as unratified evidence? The original export may be included.")) return;
      }
      const res = await verifiedPost("/api/ingest", {
        body,
        method: "POST",
        headers: { "x-fuzzy-brain-sync": "1" },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `request failed (${res.status})`);
      if (file) { setIngestResult(data.output); return; }
      const fresh = await fetchGraph();
      if (!fresh) throw new Error("Sessions synced, but the graph did not refresh. Try reloading the page.");
      setIngestResult(data.output as string);
    } catch (err) {
      setIngestError(err instanceof Error ? err.message : String(err));
    } finally {
      setIngesting(false);
    }
  };

  return (
    <div style={styles.root}>
      {mode === "face" ? (
        <FaceView
          nodes={nodes}
          edges={edges}
          selectedNode={selectedNode}
          loaded={loaded}
          onSelectNode={selectNode}
        />
      ) : (
        <BrainMap
          nodes={nodes}
          edges={edges}
          selectedNode={selectedNode}
          selectedEdge={selectedEdge}
          onSelectNode={selectNode}
          onSelectEdge={selectEdge}
          onClearSelection={clearSelection}
        />
      )}

      <header style={styles.header}>
        <span style={{ letterSpacing: 4, fontSize: 13, opacity: 0.9 }}>Tbrain</span>
        <span style={{ fontSize: 11, opacity: 0.45 }}>
          {nodes.length} nodes / {edges.length} connections
        </span>
        <div style={styles.toggle}>
          {(["face", "map"] as const).map((m) => (
            <button
              key={m}
              style={m === mode ? styles.toggleActive : styles.toggleButton}
              onClick={() => switchMode(m)}
            >
              {m}
            </button>
          ))}
        </div>
        <button
          style={styles.addButton}
          onClick={() => {
            setShowAdd(true);
            setShowTalk(false);
            clearSelection();
            dismissIngest();
          }}
        >
          + add node
        </button>
        <button
          style={styles.addButton}
          onClick={() => {
            setShowTalk(true);
            setShowAdd(false);
            clearSelection();
            dismissIngest();
          }}
        >
          {hosted ? "search + draft" : "talk"}
        </button>
        {hosted ? <>
          <label style={styles.addButton}>{ingesting ? "importing..." : "import transfer"}
            <input hidden type="file" accept=".json" disabled={ingesting} onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void runIngest(file);
            }} />
          </label>
          <form action="/agents"><button style={styles.addButton}>agents</button></form><form action="/api/auth/logout" method="post"><button style={styles.addButton}>sign out</button></form></> :
        <button style={styles.addButton} disabled={ingesting} onClick={() => runIngest()}>
          {ingesting ? "syncing sessions..." : "sync sessions"}
        </button>}
      </header>

      {loaded && !error && nodes.length === 0 && (
        <div style={styles.empty}>
          <p style={{ fontSize: 15, opacity: 0.8, margin: 0 }}>The brain is empty.</p>
          <p style={{ fontSize: 13, opacity: 0.45, marginTop: 8 }}>
            Open Claude Code in this repo and tell it a story.
          </p>
        </div>
      )}

      {error && (
        <div style={styles.empty}>
          <p style={{ fontSize: 14, color: "#ff8a8a", margin: 0 }}>Cannot reach the brain: {error}</p>
        </div>
      )}

      {showAdd && (
        <AddNodePanel
          nodes={nodes}
          onClose={() => setShowAdd(false)}
          onCreated={(saved, stillOpen) => {
            // A refresh may already include a more recent readable edit.
            const current = lastRead.current?.nodes.find(node => node.id === saved.node.id);
            applySave(saved);
            if (!stillOpen) return;
            setShowAdd(false);
            selectNode(current ?? saved.node);
          }}
        />
      )}

      {!showAdd && showTalk && (
        <CompanionPanel
          hosted={hosted}
          nodes={nodes}
          onClose={() => setShowTalk(false)}
          // The talk stays open after a save: refresh the graph so the new
          // node appears in the views, but do not steal focus from the chat.
          onSaved={applySave}
        />
      )}

      {!showAdd && !showTalk && selectedNode && (
        <NodeDetailPanel key={selectedNode.id} node={selectedNode} edges={edges} nodes={nodes} />
      )}

      {!showAdd && !showTalk && !selectedNode && !selectedEdge && (ingestResult || ingestError) && (
        <aside style={styles.panel}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: 2, opacity: 0.6 }}>
              {hosted ? "Archive import" : "Session sync"}
            </span>
            <button style={{ ...styles.toggleButton, padding: "2px 8px" }} onClick={dismissIngest}>
              close
            </button>
          </div>
          {ingestError ? (
            <p style={{ fontSize: 13, color: "#ff8a8a", marginTop: 12 }}>{ingestError}</p>
          ) : (
            <pre
              style={{
                fontSize: 12,
                lineHeight: 1.6,
                opacity: 0.85,
                marginTop: 12,
                whiteSpace: "pre-wrap",
                fontFamily: "inherit",
              }}
            >
              {ingestResult}
            </pre>
          )}
        </aside>
      )}

      {!showAdd && !showTalk && selectedEdge && (
        <aside style={styles.panel}>
          <span style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: 2, opacity: 0.6 }}>
            Connection
          </span>
          <h2 style={{ fontSize: 15, margin: "10px 0" }}>
            {typeof selectedEdge.source === "object" ? selectedEdge.source.title : ""}
            <span style={{ opacity: 0.4 }}> to </span>
            {typeof selectedEdge.target === "object" ? selectedEdge.target.title : ""}
          </h2>
          <p style={{ fontSize: 13, lineHeight: 1.6, opacity: 0.85 }}><FullReason edge={selectedEdge} /></p>
        </aside>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  // Solid night sky; the ratified studio color, no animated background behind it.
  root: { width: "100vw", height: "100vh", position: "relative", background: "#05070f" },
  header: {
    position: "absolute",
    zIndex: 2,
    top: 20,
    left: 24,
    display: "flex",
    flexDirection: "column",
    gap: 8,
    alignItems: "flex-start",
    // The header must not swallow view drags; only its buttons are clickable.
    pointerEvents: "none",
  },
  toggle: {
    pointerEvents: "auto",
    display: "flex",
    gap: 4,
  },
  toggleButton: {
    padding: "4px 12px",
    fontSize: 12,
    color: "#9fb4d8",
    background: "rgba(120,150,220,0.08)",
    border: "1px solid rgba(120,150,220,0.25)",
    borderRadius: 6,
    cursor: "pointer",
  },
  toggleActive: {
    padding: "4px 12px",
    fontSize: 12,
    color: "#dfe9ff",
    background: "rgba(110,200,255,0.18)",
    border: "1px solid rgba(110,200,255,0.5)",
    borderRadius: 6,
    cursor: "pointer",
  },
  addButton: {
    pointerEvents: "auto",
    padding: "4px 10px",
    fontSize: 12,
    color: "#9fb4d8",
    background: "rgba(120,150,220,0.08)",
    border: "1px solid rgba(120,150,220,0.25)",
    borderRadius: 6,
    cursor: "pointer",
  },
  empty: {
    position: "absolute",
    zIndex: 2,
    inset: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    textAlign: "center",
    pointerEvents: "none",
  },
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
};
