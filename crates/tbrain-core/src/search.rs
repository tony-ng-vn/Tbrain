use super::{Graph, Result};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

const TITLE: u8 = 1;
const RAW: u8 = 2;
const BODY: u8 = 4;
const WHY: u8 = 8;
const DRAFT: u8 = 16;
type Postings = BTreeMap<u32, u8>;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Exact,
    Prefix,
    Fuzzy,
}

#[derive(Clone, Serialize)]
pub struct Hit<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub score: u32,
    pub draft: bool,
}

fn lower(text: &str) -> String {
    if text.is_ascii() {
        return text.trim().to_ascii_lowercase();
    }
    text.trim().nfc().flat_map(char::to_lowercase).collect()
}

fn terms(text: &str) -> BTreeSet<String> {
    if text.is_ascii() {
        return text
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase)
            .collect();
    }
    text.nfd()
        .filter(|&c| !is_combining_mark(c))
        .flat_map(char::to_lowercase)
        .map(|c| if c == '\u{111}' { 'd' } else { c })
        .collect::<String>()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}

// One deletion from each word generates candidates for insertion, deletion,
// substitution and transposition. Restrict expansion to ordinary sized words.
fn signatures(word: &str) -> impl Iterator<Item = String> + '_ {
    std::iter::once(word.to_owned()).chain(word.char_indices().map(|(i, c)| {
        let mut key = word.to_owned();
        key.drain(i..i + c.len_utf8());
        key
    }))
}

// These fingerprints only select candidates. Every match still has to pass
// the edit check on the original token, including on a hash collision.
fn fingerprint(word: &str) -> u64 {
    let mut hash = DefaultHasher::new();
    word.hash(&mut hash);
    hash.finish()
}

#[derive(Default)]
struct TypoIndex {
    words: Vec<Arc<str>>,
    keys: Vec<(u64, usize)>,
    overlay: HashMap<String, BTreeSet<Arc<str>>>,
}

impl TypoIndex {
    fn finish(&mut self) {
        self.keys.sort_unstable();
        self.keys.dedup();
        self.keys.shrink_to_fit();
    }

    fn add(&mut self, key: &Arc<str>, draft: bool) {
        if !(3..=25).contains(&key.chars().count()) {
            return;
        }
        if draft {
            for sig in signatures(key) {
                self.overlay.entry(sig).or_default().insert(key.clone());
            }
        } else {
            let i = self.words.len();
            self.words.push(key.clone());
            self.keys
                .extend(signatures(key).map(|sig| (fingerprint(&sig), i)));
        }
    }

    fn matches(&self, word: &str) -> Vec<&Arc<str>> {
        let mut candidates = Vec::new();
        for sig in signatures(word) {
            let hash = fingerprint(&sig);
            let start = self.keys.partition_point(|&(h, _)| h < hash);
            for &(h, i) in &self.keys[start..] {
                if h != hash {
                    break;
                }
                candidates.push(&self.words[i]);
            }
            if let Some(more) = self.overlay.get(&sig) {
                candidates.extend(more);
            }
        }
        candidates.sort_unstable();
        candidates.dedup();
        candidates.retain(|key| key.as_ref() != word && within_one_edit(word, key));
        candidates
    }
}

fn within_one_edit(a: &str, b: &str) -> bool {
    if a.is_ascii() && b.is_ascii() {
        return compare_edit(a.as_bytes(), b.as_bytes());
    }
    compare_edit(
        &a.chars().collect::<Vec<_>>(),
        &b.chars().collect::<Vec<_>>(),
    )
}

fn compare_edit<T: Eq>(a: &[T], b: &[T]) -> bool {
    let (a, b) = if a.len() < b.len() { (b, a) } else { (a, b) };
    let i = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    if a.len() != b.len() {
        return a.len() == b.len() + 1 && a[i + 1..] == b[i..];
    }
    i == a.len()
        || a[i + 1..] == b[i + 1..]
        || (i + 1 < a.len() && a[i] == b[i + 1] && a[i + 1] == b[i] && a[i + 2..] == b[i + 2..])
}

pub struct Search<'a> {
    graph: &'a Graph,
    titles: Vec<String>,
    index: BTreeMap<Arc<str>, Postings>,
    typos: TypoIndex,
    drafts: HashMap<u32, BTreeSet<String>>,
    frequent: HashMap<Arc<str>, Vec<Hit<'a>>>,
}

impl<'a> Search<'a> {
    pub fn new(graph: &'a Graph) -> Self {
        let mut s = Self {
            graph,
            titles: Vec::with_capacity(graph.nodes.len()),
            index: BTreeMap::new(),
            typos: TypoIndex::default(),
            drafts: HashMap::new(),
            frequent: HashMap::new(),
        };
        for (i, node) in graph.nodes.iter().enumerate() {
            s.titles.push(lower(&node.title));
            for (text, field) in [(&node.title, TITLE), (&node.raw, RAW), (&node.body, BODY)] {
                for term in terms(text) {
                    s.add(&term, i as u32, field);
                }
            }
        }
        for edge in &graph.edges {
            let (a, b) = (graph.ids[&edge.source], graph.ids[&edge.target]);
            for term in terms(&edge.why) {
                s.add(&term, a, WHY);
                if a != b {
                    s.add(&term, b, WHY);
                }
            }
        }
        s.typos.finish();
        // Only full, normalized tokens in at least 1024 rows. The cache
        // cannot grow with requests and never observes the preview layer.
        s.frequent = s
            .index
            .iter()
            .filter(|(_, list)| list.len() >= 1024)
            .map(|(key, _)| (key.clone(), s.query(key, Mode::Exact, 100, None, false)))
            .collect();
        s
    }

    fn add(&mut self, word: &str, id: u32, field: u8) {
        if let Some(list) = self.index.get_mut(word) {
            *list.entry(id).or_default() |= field;
            return;
        }
        let key: Arc<str> = word.into();
        self.typos.add(&key, field == DRAFT);
        self.index.insert(key, BTreeMap::from([(id, field)]));
    }

    // Only the draft field changes. Remove empty postings and their typo
    // signatures so discarded words cannot accumulate across keystrokes.
    pub fn preview(&mut self, id: &str, body: Option<&str>) -> Result<()> {
        let id = self.graph.key(id)?;
        if body.is_some_and(|s| s.trim().is_empty()) {
            return Err("blank draft");
        }
        let next = body.map(terms).unwrap_or_default();
        let old = self.drafts.remove(&id).unwrap_or_default();
        for word in old.difference(&next) {
            let list = self.index.get_mut(word.as_str()).unwrap();
            let flags = list.get_mut(&id).unwrap();
            *flags &= !DRAFT;
            if *flags == 0 {
                list.remove(&id);
            }
            if list.is_empty() {
                self.index.remove(word.as_str());
                if (3..=25).contains(&word.chars().count()) {
                    for sig in signatures(word) {
                        if let Some(set) = self.typos.overlay.get_mut(&sig) {
                            set.remove(word.as_str());
                            if set.is_empty() {
                                self.typos.overlay.remove(&sig);
                            }
                        }
                    }
                }
            }
        }
        for word in next.difference(&old) {
            self.add(word, id, DRAFT);
        }
        if body.is_some() {
            self.drafts.insert(id, next);
        }
        Ok(())
    }

    fn alternatives(&self, word: &str, mode: Mode) -> Vec<(&Postings, u32)> {
        let mut out = vec![];
        if let Some(list) = self.index.get(word) {
            out.push((list, 8));
        }
        match mode {
            Mode::Prefix => {
                for (key, list) in self
                    .index
                    .range::<str, _>((std::ops::Bound::Excluded(word), std::ops::Bound::Unbounded))
                {
                    if !key.starts_with(word) {
                        break;
                    }
                    out.push((list, 4));
                }
            }
            Mode::Fuzzy if (4..=24).contains(&word.chars().count()) => {
                for key in self.typos.matches(word) {
                    out.push((&self.index[key], 2));
                }
            }
            _ => {}
        }
        out
    }

    /// AND across distinct query terms. Intersect from the rarest list and
    /// keep only the best k scores. Equal scores prefer earlier snapshot rows.
    pub fn query(
        &self,
        q: &str,
        mode: Mode,
        limit: usize,
        kind: Option<&str>,
        preview: bool,
    ) -> Vec<Hit<'a>> {
        let title = lower(q);
        if !preview && kind.is_none() && matches!(mode, Mode::Exact) && limit <= 100 {
            if let Some(hits) = self.frequent.get(title.as_str()) {
                return hits[..limit.min(hits.len())].to_vec();
            }
        }
        let words = terms(q);
        if limit == 0 || words.is_empty() || words.len() > 64 {
            return vec![];
        }
        let mut groups: Vec<_> = words
            .iter()
            .map(|word| self.alternatives(word, mode))
            .collect();
        groups.sort_by_key(|group| group.iter().map(|(p, _)| p.len()).sum::<usize>());
        let Some((first, rest)) = groups.split_first() else {
            return vec![];
        };
        let mut top = BinaryHeap::new();

        let mut visit = |id: u32, initial: u32| {
            let node = &self.graph.nodes[id as usize];
            if kind.is_some_and(|k| k != node.kind) {
                return;
            }
            let draft = preview && self.drafts.contains_key(&id);
            let mut score = initial;
            for group in rest {
                let best = group
                    .iter()
                    .filter_map(|(p, w)| p.get(&id).map(|f| weight(*f, draft) * w))
                    .max()
                    .unwrap_or(0);
                if best == 0 {
                    return;
                }
                score += best;
            }
            if self.titles[id as usize] == title {
                score += 4096;
            }
            let item = Reverse((score, Reverse(id)));
            if top.len() < limit {
                top.push(item);
            } else if item < top.peek().copied().unwrap() {
                *top.peek_mut().unwrap() = item;
            }
        };
        if let [(list, w)] = first.as_slice() {
            for (&id, &flags) in *list {
                let score = weight(flags, preview && self.drafts.contains_key(&id)) * w;
                if score != 0 {
                    visit(id, score);
                }
            }
        } else {
            let mut best = HashMap::<u32, u32>::new();
            for (list, w) in first {
                for (&id, &flags) in *list {
                    let score = weight(flags, preview && self.drafts.contains_key(&id)) * w;
                    if score != 0 {
                        let slot = best.entry(id).or_default();
                        *slot = (*slot).max(score);
                    }
                }
            }
            for (id, score) in best {
                visit(id, score);
            }
        }
        top.into_sorted_vec()
            .into_iter()
            .map(|Reverse((score, Reverse(id)))| {
                let n = &self.graph.nodes[id as usize];
                Hit {
                    id: &n.id,
                    title: &n.title,
                    score,
                    draft: preview && self.drafts.contains_key(&id),
                }
            })
            .collect()
    }
}

fn weight(flags: u8, draft: bool) -> u32 {
    if flags & TITLE != 0 {
        4
    } else if flags & (if draft { DRAFT } else { BODY }) != 0 {
        3
    } else if flags & RAW != 0 {
        2
    } else if flags & WHY != 0 {
        1
    } else {
        0
    }
}
