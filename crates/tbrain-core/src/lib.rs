//! Read-only projections of an explicit Tbrain graph snapshot.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
struct Snapshot {
    nodes: Vec<Node>,
    edges: Vec<Edge>,
}

#[derive(Deserialize, Serialize)]
pub struct Node {
    pub id: String,
    pub title: String,
    pub raw: String,
    pub body: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub created_at: Option<String>,
}

#[derive(Deserialize, Serialize)]
pub struct Edge {
    pub id: String,
    pub source: String,
    pub target: String,
    pub why: String,
    pub created_at: Option<String>,
}

// One reference in each endpoint's contiguous slice. The original directed
// edge, including its reason, lives in the snapshot exactly once.
#[derive(Clone, Copy, Default)]
struct Arc {
    other: u32,
    edge: u32,
}

pub struct Graph {
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    ids: HashMap<String, u32>,
    offsets: Vec<usize>,
    links: Vec<Arc>,
}

type Result<T> = std::result::Result<T, &'static str>;

fn blank(s: &str) -> bool {
    s.chars().all(char::is_whitespace)
}

impl Graph {
    pub fn parse(input: &[u8]) -> Result<Self> {
        let Snapshot { nodes, edges } =
            serde_json::from_slice(input).map_err(|_| "invalid graph JSON")?;
        Self::build(nodes, edges)
    }

    pub fn build(nodes: Vec<Node>, edges: Vec<Edge>) -> Result<Self> {
        if nodes.len() > u32::MAX as usize || edges.len() > u32::MAX as usize {
            return Err("snapshot exceeds dense ID capacity");
        }
        let mut ids = HashMap::with_capacity(nodes.len());
        for (i, n) in nodes.iter().enumerate() {
            if blank(&n.raw) || blank(&n.id) || ids.insert(n.id.clone(), i as u32).is_some() {
                return Err("invalid or duplicate node");
            }
        }
        let mut unique = HashSet::with_capacity(edges.len());
        let mut offsets = vec![0usize; nodes.len() + 1];
        let mut ends = Vec::with_capacity(edges.len());
        for e in &edges {
            if blank(&e.why) || blank(&e.id) || !unique.insert(&e.id) {
                return Err("invalid or duplicate edge");
            }
            let a = *ids.get(&e.source).ok_or("unknown source")?;
            let b = *ids.get(&e.target).ok_or("unknown target")?;
            offsets[a as usize] += 1;
            if a != b {
                offsets[b as usize] += 1;
            }
            ends.push((a, b));
        }
        drop(unique);
        for i in 1..offsets.len() {
            offsets[i] = offsets[i]
                .checked_add(offsets[i - 1])
                .ok_or("too many links")?;
        }
        let mut links = vec![Arc::default(); offsets[nodes.len()]];
        // Fill each row backwards so its ending offset becomes the start.
        // Visiting edges in reverse retains snapshot order without a second cursor.
        for (i, (a, b)) in ends.into_iter().enumerate().rev() {
            let mut push = |from: u32, other| {
                let slot = &mut offsets[from as usize];
                *slot -= 1;
                links[*slot] = Arc {
                    other,
                    edge: i as u32,
                };
            };
            push(a, b);
            if a != b {
                push(b, a);
            }
        }
        Ok(Self {
            nodes,
            edges,
            ids,
            offsets,
            links,
        })
    }

    fn key(&self, id: &str) -> Result<u32> {
        self.ids.get(id).copied().ok_or("unknown node")
    }
    fn adjacent(&self, i: u32) -> &[Arc] {
        &self.links[self.offsets[i as usize]..self.offsets[i as usize + 1]]
    }
    pub fn node(&self, id: &str) -> Result<&Node> {
        Ok(&self.nodes[self.key(id)? as usize])
    }
    pub fn neighbors(&self, id: &str) -> Result<impl ExactSizeIterator<Item = &Edge>> {
        Ok(self
            .adjacent(self.key(id)?)
            .iter()
            .map(|link| &self.edges[link.edge as usize]))
    }
    pub fn walker(&self) -> Walker<'_> {
        Walker {
            graph: self,
            queue: Vec::new(),
            visited: vec![false; self.nodes.len()],
        }
    }
}

/// Each discovered node keeps its incoming edge and its parent's queue position.
pub struct Walker<'a> {
    graph: &'a Graph,
    queue: Vec<(Arc, u32)>,
    visited: Vec<bool>,
}

impl<'a> Walker<'a> {
    /// Find a shortest undirected chain. Preserve original edge orientation,
    /// including when the chain traverses a link in reverse.
    pub fn path(&mut self, from: &str, to: &str, max_hops: usize) -> Result<Option<Vec<&'a Edge>>> {
        let start = self.graph.key(from)?;
        let goal = self.graph.key(to)?;
        if start == goal {
            return Ok(Some(vec![]));
        }
        for (link, _) in self.queue.drain(..) {
            self.visited[link.other as usize] = false;
        }
        // Position zero is the root. Reconstruction skips its placeholder edge.
        let root = Arc {
            other: start,
            edge: 0,
        };
        self.queue.push((root, 0));
        self.visited[start as usize] = true;
        let mut head = 0;
        for depth in 1..=max_hops {
            let end = self.queue.len();
            if head == end {
                break;
            }
            for i in head..end {
                let (here, _) = self.queue[i];
                for link in self.graph.adjacent(here.other) {
                    if link.other == goal {
                        let mut path = Vec::with_capacity(depth);
                        path.push(&self.graph.edges[link.edge as usize]);
                        let mut p = i;
                        while p > 0 {
                            let (step, parent) = self.queue[p];
                            path.push(&self.graph.edges[step.edge as usize]);
                            p = parent as usize;
                        }
                        path.reverse();
                        return Ok(Some(path));
                    }
                    if depth < max_hops && !self.visited[link.other as usize] {
                        self.visited[link.other as usize] = true;
                        self.queue.push((*link, i as u32));
                    }
                }
            }
            head = end;
        }
        Ok(None)
    }
}

mod search;
pub use search::{Hit, Mode, Search};
