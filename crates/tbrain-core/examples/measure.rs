//! Deterministic CPU workloads. No disk or database access.
use std::{hint::black_box, time::Instant};
use tbrain_core::{Edge, Graph, Mode, Node, Search};

fn measure<T>(name: &str, iterations: usize, mut f: impl FnMut(usize) -> T) {
    for i in 0..20 {
        black_box(f(i));
    }
    let mut samples = Vec::with_capacity(iterations);
    for i in 0..iterations {
        let start = Instant::now();
        let result = black_box(f(i));
        samples.push(start.elapsed().as_nanos());
        drop(result);
    }
    samples.sort_unstable();
    println!(
        "{name:24} {:9} {:9} {:9}",
        samples[iterations / 2],
        samples[iterations * 95 / 100],
        samples[iterations * 99 / 100]
    );
}

fn main() {
    let n = std::env::args()
        .nth(1)
        .map(|v| v.parse().unwrap())
        .unwrap_or(50000usize);
    assert!((1000..=1_000_000).contains(&n));
    let nodes = (0..n)
        .map(|i| Node {
            id: i.to_string(),
            kind: "story".into(),
            title: format!("Festival key{i:07}"),
            raw: format!("Original entry about station number {}", i % 500),
            body: format!("Travel to the harbor for meeting group{}", i % 1000),
            created_at: None,
        })
        .collect();
    let edges = (0..4 * n)
        .map(|i| Edge {
            id: i.to_string(),
            source: (i % n).to_string(),
            target: ((i + 1 + i / n) % n).to_string(),
            why: "These two trips share the same ticket".into(),
            created_at: None,
        })
        .collect();
    let started = Instant::now();
    let graph = Graph::build(nodes, edges).unwrap();
    let built = started.elapsed();
    let started = Instant::now();
    let mut search = Search::new(&graph);
    println!(
        "{n} nodes, {} edges. Graph build {:?}, search build {:?}",
        4 * n,
        built,
        started.elapsed()
    );
    let mut walk = graph.walker();
    let ids: Vec<_> = (0..1000)
        .map(|i| ((i * 7919) % (n - 12)).to_string())
        .collect();
    let queries: Vec<_> = ids
        .iter()
        .map(|id| format!("festival key{:07}", id.parse::<usize>().unwrap()))
        .collect();
    let ends: Vec<_> = ids
        .iter()
        .map(|id| (id.parse::<usize>().unwrap() + 12).to_string())
        .collect();
    for i in 0..ids.len() {
        assert_eq!(
            search.query(&queries[i], Mode::Exact, 10, None, false)[0].id,
            ids[i]
        );
        assert_eq!(graph.neighbors(&ids[i]).unwrap().count(), 8);
        assert_eq!(walk.path(&ids[i], &ends[i], 3).unwrap().unwrap().len(), 3);
    }
    println!("operation                   p50 ns    p95 ns    p99 ns");
    measure("exact two terms", 1000, |i| {
        search.query(&queries[i], Mode::Exact, 10, None, false)
    });
    measure("prefix ten matches", 1000, |i| {
        search.query(&queries[i][9..18], Mode::Prefix, 10, None, false)
    });
    measure("one typo", 1000, |i| {
        search.query(
            &queries[i].replace("festival", "festval"),
            Mode::Fuzzy,
            10,
            None,
            false,
        )
    });
    measure("common term", 100, |_| {
        search.query("harbor", Mode::Exact, 10, None, false)
    });
    measure("eight edge ids", 1000, |i| {
        graph
            .neighbors(&ids[i])
            .unwrap()
            .map(|e| e.id.len())
            .sum::<usize>()
    });
    measure("three hop path", 1000, |i| {
        walk.path(&ids[i], &ends[i], 3).unwrap().unwrap()
    });
    measure("preview revision", 1000, |i| {
        search
            .preview(
                "0",
                Some(if i % 2 == 0 {
                    "new draft harbor"
                } else {
                    "new draft train"
                }),
            )
            .unwrap()
    });
}
