use tbrain_core::{Graph, Mode::*, Node, Search};

fn fixture() -> Graph {
    Graph::parse(br#"{"nodes":[
 {"id":"a","type":"story","title":"\u0110\u00e0 N\u1eb5ng","body":"festival travels","raw":" rawtoken "},
 {"id":"b","type":"place","title":"Da Nang","body":"marble mountain","raw":"history"},
 {"id":"c","type":"story","title":"festival","body":"another","raw":"third"}],
 "edges":[{"id":"1","source":"b","target":"a","why":"lantern crossing"}]}"#).unwrap()
}

#[test]
fn search_lanes_are_explicit_and_stable() {
    let g = fixture();
    let s = Search::new(&g);
    let ids = |q, m, k| {
        s.query(q, m, k, None, false)
            .into_iter()
            .map(|hit| hit.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(ids("da nang", Exact, 3), ["b", "a"]);
    assert_eq!(ids("\u{0110}a\u{0300} N\u{1eb5}ng", Exact, 2), ["a", "b"]);
    assert_eq!(ids("festival", Exact, 2), ["c", "a"]);
    assert_eq!(ids("festival tra", Prefix, 1), ["a"]);
    assert!(ids("mountan", Exact, 3).is_empty());
    for query in ["mountan", "mountains", "mountzin", "mountian"] {
        assert_eq!(ids(query, Fuzzy, 1), ["b"]);
    }
    assert!(ids("mounxxx", Fuzzy, 1).is_empty());
    assert_eq!(ids("lantern", Exact, 3), ["a", "b"]);
    assert_eq!(
        s.query("lantern", Exact, 1, Some("place"), false)[0].id,
        "b"
    );
    assert!(ids("", Prefix, 10).is_empty());
    assert!(ids("festival", Exact, 0).is_empty());
}

#[test]
fn previews_never_replace_the_approved_snapshot() {
    let g = fixture();
    let mut s = Search::new(&g);
    s.preview("a", Some("draft words")).unwrap();
    assert!(s.query("draft", Exact, 3, None, false).is_empty());
    assert!(s.query("draft", Exact, 3, None, true)[0].draft);
    assert!(s.query("travels", Exact, 3, None, true).is_empty());
    assert_eq!(s.query("travels", Exact, 3, None, false)[0].id, "a");
    assert!(s.preview("a", Some("  ")).is_err());
    s.preview("a", Some("second")).unwrap();
    assert!(s.query("draft", Exact, 3, None, true).is_empty());
    assert_eq!(s.query("rawtoken", Exact, 3, None, true)[0].id, "a");
    s.preview("a", None).unwrap();
    assert_eq!(s.query("travels", Exact, 3, None, true)[0].id, "a");
    assert_eq!(g.node("a").unwrap().body, "festival travels");
}

#[test]
fn frequent_results_match_full_ranking_and_bypass_for_drafts_and_filters() {
    let nodes = (0..1500)
        .map(|i| Node {
            id: i.to_string(),
            kind: if i == 1499 { "place" } else { "story" }.into(),
            title: if i == 1460 { "harbor" } else { "another" }.into(),
            raw: "raw".into(),
            body: "harbor".into(),
            created_at: None,
        })
        .collect();
    let graph = Graph::build(nodes, vec![]).unwrap();
    let mut s = Search::new(&graph);
    let full = s.query("harbor", Exact, 1500, None, false);
    assert_eq!(full[0].id, "1460");
    for k in [1, 10, 100, 101] {
        let top = s.query("Harbor", Exact, k, None, false);
        assert_eq!(top.len(), k);
        for (a, b) in top.iter().zip(&full) {
            assert_eq!((a.id, a.score), (b.id, b.score));
        }
    }
    s.preview("0", Some("mountain")).unwrap();
    assert_eq!(s.query("harbor", Exact, 2, None, true)[1].id, "1");
    assert_eq!(s.query("harbor", Exact, 2, None, false)[1].id, "0");
    assert_eq!(
        s.query("harbor", Exact, 1, Some("place"), false)[0].id,
        "1499"
    );
    assert_eq!(s.query("harbor!", Exact, 1, None, false)[0].score, 32);
}

#[test]
fn overlapping_typo_keys_survive_draft_churn() {
    let g = fixture();
    let mut s = Search::new(&g);
    for _ in 0..10 {
        s.preview("a", Some("lanterns seashore")).unwrap();
        s.preview("c", Some("seashore")).unwrap();
        assert_eq!(s.query("seashoe", Fuzzy, 3, None, true).len(), 2);
        // On a, the prefix on the draft beats the exact edge reason.
        let ranked = s.query("lantern sea", Prefix, 3, None, true);
        assert_eq!((ranked[0].id, ranked[0].score), ("a", 24));
        assert!(s.query("seashoe", Fuzzy, 3, None, false).is_empty());
        s.preview("a", None).unwrap();
        assert_eq!(s.query("seashoe", Fuzzy, 3, None, true)[0].id, "c");
        s.preview("c", None).unwrap();
        assert!(s.query("seashoe", Fuzzy, 3, None, true).is_empty());
        assert_eq!(s.query("lantrn", Fuzzy, 3, None, true).len(), 2);
    }
}
