"use client";

import { connectionTargets } from "@/lib/connection-targets";
import { saveNode, type SavedNode } from "@/lib/graph-client";

import { memo, useCallback, useRef, useState } from "react";

type BrainNode = { id: string; type: string; title: string };
type ConnectionDraft = { targetId: string; why: string };

// Keep the node list out of story and reason keystrokes.
const ConnectionTarget = memo(function ConnectionTarget({
  nodes, value, index, disabled, onChange,
}: {
  nodes: BrainNode[];
  value: string;
  index: number;
  disabled: boolean;
  onChange: (i: number, patch: Partial<ConnectionDraft>) => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const { items, more } = connectionTargets(nodes, query, page, value);
  const browse = (next: number) => {
    setPage(next);
    onChange(index, { targetId: "" });
  };
  return (
    <>
      {(query || page > 0 || more) && (
        <input type="search" disabled={disabled} style={styles.input} aria-label="Search connection targets"
          placeholder="Search by title or type" value={query} onChange={event => {
            setQuery(event.target.value);
            browse(0);
          }} />
      )}
      <select disabled={disabled} style={styles.input} aria-label="Connection target" value={value}
        onChange={(e) => onChange(index, { targetId: e.target.value })}>
        <option value="">{items.length ? "connect to..." : "No matches"}</option>
        {items.map((n) => (
          <option key={n.id} value={n.id}>
            {n.title} ({n.type})
          </option>
        ))}
      </select>
      {(page > 0 || more) && (
        <nav aria-label="Target pages" style={{ display: "flex", gap: 8 }}>
          <button style={styles.ghostButton} disabled={disabled || !page} onClick={() => browse(page - 1)}>Previous</button>
          <button style={styles.ghostButton} disabled={disabled || !more} onClick={() => browse(page + 1)}>Next</button>
        </nav>
      )}
    </>
  );
});

export default function AddNodePanel({
  nodes,
  onClose,
  onCreated,
}: {
  nodes: BrainNode[];
  onClose: () => void;
  onCreated: (saved: SavedNode, stillOpen: boolean) => void;
}) {
  const titleInput = useRef<HTMLInputElement>(null);
  const storyInput = useRef<HTMLTextAreaElement>(null);
  const nextKey = useRef(0);
  const [connections, setConnections] = useState<(ConnectionDraft & { key: number })[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const updateConnection = useCallback((i: number, patch: Partial<ConnectionDraft>) =>
    setConnections((prev) => prev.map((c, j) => (j === i ? { ...c, ...patch } : c))), []);

  const submit = async () => {
    setError(null);
    const title = titleInput.current!.value;
    const story = storyInput.current!;
    const raw = story.value;
    if (!title.trim()) return setError("A title is required.");
    for (const c of connections) {
      if (!c.targetId || !nodes.some(node => node.id === c.targetId)) return setError("Every connection needs a target node.");
      if (!c.why.trim()) return setError("Every connection needs a why sentence.");
    }
    setSaving(true);
    try {
      const saved = await saveNode({
        title, raw, connections: connections.map(({ targetId, why }) => ({ targetId, why })),
      });
      // Closing the panel does not cancel an approved write already on the server.
      onCreated(saved, storyInput.current === story);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  return (
    <aside style={styles.panel}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={styles.heading}>New node</span>
        <button style={styles.ghostButton} onClick={onClose}>
          close
        </button>
      </div>

      <label style={styles.label}>
        Title
        <input
          style={styles.input}
          disabled={saving}
          ref={titleInput}
          placeholder="One line that names it"
        />
      </label>

      <label style={styles.label}>
        Story
        <textarea
          style={{ ...styles.input, minHeight: 110, resize: "vertical" }}
          disabled={saving}
          ref={storyInput}
          placeholder="The full story, as long as it needs to be"
        />
      </label>

      <span style={styles.heading}>Connections</span>
      {connections.map((c, i) => (
        <div key={c.key} style={styles.connection}>
          <ConnectionTarget disabled={saving} nodes={nodes} index={i} value={c.targetId} onChange={updateConnection} />
          <textarea
            style={{ ...styles.input, minHeight: 48, resize: "vertical" }}
            disabled={saving}
            value={c.why}
            onChange={(e) => updateConnection(i, { why: e.target.value })}
            placeholder="Why do these connect? (required)"
          />
          <button
            style={styles.ghostButton}
            disabled={saving}
            onClick={() => setConnections((prev) => prev.filter((_, j) => j !== i))}
          >
            remove
          </button>
        </div>
      ))}
      <button
        style={styles.ghostButton}
        onClick={() => {
          const key = nextKey.current++;
          setConnections(prev => [...prev, { key, targetId: "", why: "" }]);
        }}
        disabled={saving || nodes.length === 0}
      >
        + add connection{nodes.length === 0 ? " (no other nodes yet)" : ""}
      </button>

      {error && <p style={{ color: "#ff8a8a", fontSize: 12, margin: "10px 0 0" }}>{error}</p>}

      <button style={styles.submit} onClick={submit} disabled={saving}>
        {saving ? "adding..." : "Add to the brain"}
      </button>
    </aside>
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
    background: "rgba(4, 8, 18, 0.92)",
    borderLeft: "1px solid rgba(120,150,220,0.15)",
    backdropFilter: "blur(6px)",
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
  heading: {
    fontSize: 11,
    textTransform: "uppercase",
    letterSpacing: 2,
    opacity: 0.6,
  },
  label: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    fontSize: 11,
    textTransform: "uppercase",
    letterSpacing: 2,
    opacity: 0.8,
  },
  input: {
    width: "100%",
    padding: "8px 10px",
    fontSize: 13,
    letterSpacing: 0,
    textTransform: "none",
    color: "#c9d4e3",
    background: "rgba(120,150,220,0.08)",
    border: "1px solid rgba(120,150,220,0.2)",
    borderRadius: 6,
    outline: "none",
    // Avoid repeated webfont fallback during native layout of long Vietnamese drafts.
    fontFamily: "system-ui, sans-serif",
  },
  connection: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    padding: "10px 12px",
    background: "rgba(120,150,220,0.06)",
    borderRadius: 8,
  },
  ghostButton: {
    alignSelf: "flex-start",
    padding: "4px 10px",
    fontSize: 12,
    color: "#9fb4d8",
    background: "transparent",
    border: "1px solid rgba(120,150,220,0.25)",
    borderRadius: 6,
    cursor: "pointer",
  },
  submit: {
    marginTop: 8,
    padding: "10px 12px",
    fontSize: 13,
    letterSpacing: 1,
    color: "#dfe9ff",
    background: "rgba(110,200,255,0.15)",
    border: "1px solid rgba(110,200,255,0.45)",
    borderRadius: 8,
    cursor: "pointer",
  },
};
