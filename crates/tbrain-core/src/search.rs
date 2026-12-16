use super::{Graph, Result};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap};
use std::hash::{BuildHasher, BuildHasherDefault, DefaultHasher};
use std::ops::Bound::{Excluded, Unbounded};
use std::sync::Arc;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

const TITLE: u8 = 1;
const RAW: u8 = 2;
const BODY: u8 = 4;
const WHY: u8 = 8;
const DRAFT: u8 = 16;
type Postings = Vec<(u32, u8)>;

// Borrow the original flags for an unambiguous word. Expanded terms
// store the highest score per row, already adjusted for the draft view.
struct Matches<'a> {
    rows: Cow<'a, [(u32, u8)]>,
    factor: u32, // Zero means the scores have already been computed.
}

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

fn lower(text: &str) -> Cow<'_, str> {
    let text = text.trim();
    if text
        .bytes()
        .all(|b| b.is_ascii() && !b.is_ascii_uppercase())
    {
        return Cow::Borrowed(text);
    }
    Cow::Owned(if text.is_ascii() {
        text.to_ascii_lowercase()
    } else {
        text.nfc().flat_map(char::to_lowercase).collect()
    })
}

fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    text.nfd()
        .filter(|&c| !is_combining_mark(c))
        .flat_map(char::to_lowercase)
        .map(|c| if c == '\u{111}' { 'd' } else { c })
        .collect()
}

fn terms(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
}

// A deletion on either side covers all four edits. Skip repeated
// deletions and check every candidate against its original spelling.
fn signatures(word: &str) -> Vec<u64> {
    if !(3..=25).contains(&word.chars().count()) {
        return Vec::new();
    }
    let hasher = BuildHasherDefault::<DefaultHasher>::default();
    let mut keys = Vec::with_capacity(word.len() + 1);
    keys.push(hasher.hash_one(word));
    let mut previous = None;
    let mut key = String::with_capacity(word.len());
    for (i, c) in word.char_indices() {
        if previous.replace(c) != Some(c) {
            key.clear();
            key.push_str(&word[..i]);
            key.push_str(&word[i + c.len_utf8()..]);
            keys.push(hasher.hash_one(&key));
        }
    }
    keys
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
    index: HashMap<Arc<str>, usize>,
    prefixes: BTreeMap<Arc<str>, usize>,
    words: Vec<(Arc<str>, Postings)>,
    free: Vec<usize>,
    typos: Vec<Vec<(u64, usize)>>,
    drafts: HashMap<u32, BTreeSet<String>>,
    frequent: HashMap<Arc<str>, Vec<Hit<'a>>>,
}

impl<'a> Search<'a> {
    pub fn new(graph: &'a Graph) -> Self {
        let mut s = Self {
            graph,
            titles: Vec::with_capacity(graph.nodes.len()),
            index: HashMap::new(),
            prefixes: BTreeMap::new(),
            words: Vec::new(),
            free: Vec::new(),
            typos: Vec::new(),
            drafts: HashMap::new(),
            frequent: HashMap::new(),
        };
        // Visit each node once, including both directions of its edges. Each
        // term can append or merge the last row without searching the list.
        for (i, node) in graph.nodes.iter().enumerate() {
            s.titles.push(lower(&node.title).into_owned());
            let mut add = |text: &str, field| {
                for word in terms(&fold(text)) {
                    let list = s.postings(word);
                    match list.last_mut() {
                        Some((id, flags)) if *id == i as u32 => *flags |= field,
                        _ => list.push((i as u32, field)),
                    }
                }
            };
            add(&node.title, TITLE);
            add(&node.raw, RAW);
            add(&node.body, BODY);
            let mut last = "";
            for link in graph.adjacent(i as u32) {
                let why = &graph.edges[link.edge as usize].why;
                if why != last {
                    add(why, WHY);
                    last = why;
                }
            }
        }
        // One bucket per distinct word keeps deletion lookups short.
        s.typos = vec![Vec::new(); s.words.len().max(64).next_power_of_two()];
        for i in 0..s.words.len() {
            s.index_typos(i);
        }
        s.prefixes = s.index.iter().map(|(k, &i)| (k.clone(), i)).collect();
        s.frequent = s
            .words
            .iter()
            .filter(|(_, list)| list.len() >= 1024)
            .map(|(key, _)| (key.clone(), s.query(key, Mode::Exact, 100, None, false)))
            .collect();
        s
    }

    fn index_typos(&mut self, i: usize) {
        let mask = self.typos.len() - 1;
        for sig in signatures(&self.words[i].0) {
            self.typos[sig as usize & mask].push((sig, i));
        }
    }

    fn postings(&mut self, word: &str) -> &mut Postings {
        if let Some(&i) = self.index.get(word) {
            return &mut self.words[i].1;
        }
        let i = self.free.pop().unwrap_or_else(|| {
            self.words.push(Default::default());
            self.words.len() - 1
        });
        let key: Arc<str> = word.into();
        self.index.insert(key.clone(), i);
        self.words[i].0 = key;
        // Construction fills both secondary indexes in bulk.
        if !self.typos.is_empty() {
            self.prefixes.insert(self.words[i].0.clone(), i);
            self.index_typos(i);
        }
        &mut self.words[i].1
    }

    pub fn preview(&mut self, id: &str, body: Option<&str>) -> Result<()> {
        let id = self.graph.key(id)?;
        if body.is_some_and(|s| s.trim().is_empty()) {
            return Err("blank draft");
        }
        let next: BTreeSet<_> = terms(&fold(body.unwrap_or_default()))
            .map(str::to_owned)
            .collect();
        let old = self.drafts.remove(&id).unwrap_or_default();
        for word in old.symmetric_difference(&next) {
            // Only changed terms toggle the draft bit. Approved fields stay intact.
            let list = self.postings(word);
            match list.binary_search_by_key(&id, |row| row.0) {
                Err(pos) => list.insert(pos, (id, DRAFT)),
                Ok(pos) => {
                    list[pos].1 ^= DRAFT;
                    if list[pos].1 == 0 {
                        list.remove(pos);
                    }
                }
            }
            if list.is_empty() {
                let i = self.index.remove(word.as_str()).unwrap();
                self.words[i] = Default::default();
                self.free.push(i);
                self.prefixes.remove(word.as_str());
                let mask = self.typos.len() - 1;
                for sig in signatures(word) {
                    self.typos[sig as usize & mask].retain(|&(_, j)| j != i);
                }
            }
        }
        if body.is_some() {
            self.drafts.insert(id, next);
        }
        Ok(())
    }

    fn matches(&self, word: &str, mode: Mode, preview: bool) -> Matches<'_> {
        let mut out = Vec::new();
        if let Some(&i) = self.index.get(word) {
            out.push((&self.words[i].1, 8));
        }
        match mode {
            Mode::Prefix => {
                for (key, &i) in self.prefixes.range::<str, _>((Excluded(word), Unbounded)) {
                    if !key.starts_with(word) {
                        break;
                    }
                    out.push((&self.words[i].1, 4));
                }
            }
            Mode::Fuzzy if (4..=24).contains(&word.chars().count()) => {
                let mut ids = Vec::new();
                for sig in signatures(word) {
                    let bucket = &self.typos[sig as usize & (self.typos.len() - 1)];
                    ids.extend(bucket.iter().filter_map(|&(h, i)| (h == sig).then_some(i)));
                }
                ids.sort_unstable();
                ids.dedup();
                for i in ids {
                    let (key, list) = &self.words[i];
                    if key.as_ref() != word && within_one_edit(word, key) {
                        out.push((list, 2));
                    }
                }
            }
            _ => {}
        }
        if let [(rows, factor)] = out.as_slice() {
            return Matches {
                rows: Cow::Borrowed(rows),
                factor: *factor,
            };
        }
        let mut rows = Vec::with_capacity(out.len());
        for (list, factor) in out {
            for &(id, flags) in list {
                let score = weight(flags, preview && self.drafts.contains_key(&id), factor);
                if score > 0 {
                    rows.push((id, score as u8));
                }
            }
        }
        // The maximum score sorts first for each row.
        rows.sort_unstable_by_key(|&(id, score)| (id, Reverse(score)));
        rows.dedup_by_key(|row| row.0);
        Matches {
            rows: Cow::Owned(rows),
            factor: 0,
        }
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
            if let Some(hits) = self.frequent.get(title.as_ref()) {
                return hits[..limit.min(hits.len())].to_vec();
            }
        }
        let folded = (!q.is_ascii()).then(|| fold(q));
        let mut words: Vec<_> = terms(folded.as_deref().unwrap_or(&title)).collect();
        words.sort_unstable();
        words.dedup();
        if limit == 0 || words.is_empty() || words.len() > 64 {
            return vec![];
        }
        let mut groups: Vec<_> = words
            .into_iter()
            .map(|word| self.matches(word, mode, preview))
            .collect();
        groups.sort_unstable_by_key(|group| group.rows.len());
        let (first, rest) = groups.split_first().unwrap();
        let mut top = BinaryHeap::with_capacity(limit.min(first.rows.len()));

        'rows: for &(id, flags) in first.rows.iter() {
            let node = &self.graph.nodes[id as usize];
            if kind.is_some_and(|k| k != node.kind) {
                continue;
            }
            let draft = preview && self.drafts.contains_key(&id);
            let mut score = weight(flags, draft, first.factor);
            if score == 0 {
                continue;
            }
            for group in rest {
                let i = if group.rows.len() == self.titles.len() {
                    id as usize
                } else if let Ok(pos) = group.rows.binary_search_by_key(&id, |row| row.0) {
                    pos
                } else {
                    continue 'rows;
                };
                let best = weight(group.rows[i].1, draft, group.factor);
                if best == 0 {
                    continue 'rows;
                }
                score += best;
            }
            if self.titles[id as usize] == title.as_ref() {
                score += 4096;
            }
            let item = Reverse((score, Reverse(id)));
            if top.len() < limit {
                top.push(item);
            } else if item < top.peek().copied().unwrap() {
                *top.peek_mut().unwrap() = item;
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

fn weight(flags: u8, draft: bool, factor: u32) -> u32 {
    if factor == 0 {
        return flags as u32;
    }
    let value = if flags & TITLE != 0 {
        4
    } else if flags & (if draft { DRAFT } else { BODY }) != 0 {
        3
    } else if flags & RAW != 0 {
        2
    } else if flags & WHY != 0 {
        1
    } else {
        0
    };
    value * factor
}
