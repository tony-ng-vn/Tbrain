// Offline fixture replay after retrieval, fusion and one-hop expansion.
// Accept scores, IDs and source metadata only. No database or inference.
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::{io, time::Instant};

const SHORTLIST: usize = 25;
const LIMIT: usize = 10;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    rows: Vec<Row>,
    edges: Option<Vec<[String; 2]>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    id: String,
    rrf: f64,
    exact: bool,
    lexical: bool,
    sim: Option<f64>,
    cosine: f64,
    rare: bool,
    title: bool,
    date: f64,
    observation: Option<String>,
    correction: bool,
    links: Vec<String>,
    incomplete: bool,
    provenance: Value,
    #[serde(skip)]
    score: f64,
}

impl Row {
    fn strong(&self) -> bool {
        self.lexical || self.sim.is_some_and(|v| v >= 0.7)
    }

    fn priority(&self) -> (bool, bool) {
        (self.exact, self.strong())
    }
}

fn reserve(keep: &mut HashSet<usize>, i: usize) -> bool {
    keep.contains(&i) || keep.len() < LIMIT && keep.insert(i)
}

fn rank(Frame { mut rows, edges }: Frame) -> Value {
    let start = Instant::now();
    rows.sort_by(|a, b| {
        b.priority()
            .cmp(&a.priority())
            .then_with(|| b.rrf.total_cmp(&a.rrf))
    });
    let mut seen = HashSet::new();
    rows.retain(|r| {
        r.correction
            || !r.links.is_empty()
            || r.incomplete
            || r.observation
                .as_ref()
                .is_none_or(|hash| seen.insert(hash.clone()))
    });
    let candidates: Vec<_> = rows.iter().map(|r| r.id.clone()).collect();
    let n = rows.len().min(SHORTLIST);
    let top = &mut rows[..n];
    let peak = top.iter().map(|r| r.rrf).fold(0.0, f64::max);
    for r in top.iter_mut() {
        let fused = if peak > 0.0 { r.rrf / peak } else { 0.0 };
        r.score = 6.0 * fused
            + 0.3 * r.cosine
            + 0.5 * r.date
            + 0.5 * f64::from(r.rare)
            + 0.2 * f64::from(r.title);
    }
    top.sort_by(|a, b| {
        b.priority()
            .cmp(&a.priority())
            .then_with(|| b.score.total_cmp(&a.score))
            .then_with(|| a.id.cmp(&b.id))
    });

    // Reserve the lead result, approved conflicts and correction groups before
    // filling the display. Never add an endpoint outside the admitted rows.
    let ids: HashMap<_, _> = rows
        .iter()
        .enumerate()
        .map(|(i, r)| (r.id.as_str(), i))
        .collect();
    let mut incomplete = edges.is_none();
    let mut keep = HashSet::new();
    if n > 0 {
        keep.insert(0);
    }
    let mut conflicts = Vec::new();
    for [a, b] in edges.unwrap_or_default() {
        if a == b {
            continue;
        }
        let (Some(&i), Some(&j)) = (ids.get(a.as_str()), ids.get(b.as_str())) else {
            incomplete = true;
            continue;
        };
        if rows[i].strong() || rows[j].strong() {
            conflicts.push((i, j));
            incomplete |= !reserve(&mut keep, i);
            incomplete |= !reserve(&mut keep, j);
        }
    }
    for (i, row) in rows.iter().enumerate() {
        incomplete |= row.incomplete;
        for link in &row.links {
            incomplete |= !reserve(&mut keep, i);
            incomplete |= !ids
                .get(format!("evidence:{link}").as_str())
                .is_some_and(|&j| reserve(&mut keep, j));
        }
    }
    for i in 0..n {
        if keep.len() == LIMIT {
            break;
        }
        keep.insert(i);
    }
    let shown: Vec<_> = rows
        .iter()
        .enumerate()
        .filter(|(i, _)| keep.contains(i))
        .map(|(_, r)| r)
        .collect();
    let state = if shown.is_empty() {
        "missing"
    } else if conflicts
        .iter()
        .any(|(i, j)| keep.contains(i) && keep.contains(j))
    {
        "conflicting"
    } else if shown
        .iter()
        .any(|r| r.strong() && r.id.starts_with("node:"))
    {
        if incomplete {
            "partial"
        } else {
            "supported"
        }
    } else if shown.iter().any(|r| r.strong()) {
        "evidence"
    } else {
        "partial"
    };
    let elapsed = start.elapsed().as_secs_f64() * 1e6;
    json!({
        "candidates": candidates, "state": state, "incomplete": incomplete, "elapsed": elapsed,
        "order": shown.iter().map(|r| &r.id).collect::<Vec<_>>(),
        "corrections": shown.iter().map(|r| &r.links[..r.links.len().min(LIMIT)]).collect::<Vec<_>>(),
        "provenance": shown.iter().map(|r| &r.provenance).collect::<Vec<_>>(),
    })
}

fn main() -> io::Result<()> {
    let frames: Vec<Frame> = serde_json::from_reader(io::stdin().lock())
        .map_err(|_| io::Error::other("invalid rank replay"))?;
    let results: Vec<_> = frames.into_iter().map(rank).collect();
    serde_json::to_writer(io::stdout().lock(), &results).map_err(io::Error::other)
}
