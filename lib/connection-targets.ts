type Target = { id: string; title: string; type: string };
const pageSize = 50;

// Match composed and decomposed input without rewriting the displayed title.
const fold = (text: string) => text.normalize().toLowerCase();

export function connectionTargets(nodes: Target[], query: string, page: number, selected = "") {
  const term = fold(query.trim());
  const items: Target[] = [];
  let skip = page * pageSize;
  let more = false;
  for (const node of nodes) {
    if (term && !fold(node.title).includes(term) && !fold(node.type).includes(term)) continue;
    if (skip > 0) { skip--; continue; }
    if (items.length === pageSize) { more = true; break; }
    items.push(node);
  }
  // A focus refresh can insert a node before the current page.
  if (selected && !items.some(node => node.id === selected)) {
    const pinned = nodes.find(node => node.id === selected);
    if (pinned) items.push(pinned);
  }
  return { items, more };
}
