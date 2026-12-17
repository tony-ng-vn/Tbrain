type Target = { id: string; title: string; type: string };
const pageSize = 50;

// Match composed and decomposed input without rewriting the displayed title.
const fold = (text: string) => text.normalize().toLowerCase();

// Populate only the part of a list we visit. Let a refresh release the old list.
type SearchText = { title: string; type: string; foldedTitle: string; foldedType: string };
const searchText = new WeakMap<Target[], SearchText[]>();

export function connectionTargets(nodes: Target[], query: string, page: number, selected = "") {
  const term = fold(query.trim());
  const items: Target[] = [];
  let skip = page * pageSize;
  let more = false;
  let cache = term ? searchText.get(nodes) : undefined;
  if (term && !cache) {
    cache = [];
    searchText.set(nodes, cache);
  }
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (cache) {
      let entry = cache[i];
      const { title, type } = node;
      if (!entry || entry.title !== title || entry.type !== type) {
        entry = cache[i] = { title, type, foldedTitle: fold(title), foldedType: fold(type) };
      }
      if (!entry.foldedTitle.includes(term) && !entry.foldedType.includes(term)) continue;
    }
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
