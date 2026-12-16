use tbrain_core::{Graph, Mode, Search};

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
    assert_eq!(ids("da nang", Mode::Exact, 3), ["b", "a"]);
    assert_eq!(
        ids("\u{0110}a\u{0300} N\u{1eb5}ng", Mode::Exact, 2),
        ["a", "b"]
    );
    assert_eq!(ids("festival", Mode::Exact, 2), ["c", "a"]);
    assert_eq!(ids("festival tra", Mode::Prefix, 1), ["a"]);
    assert_eq!(ids("mountan", Mode::Exact, 3), Vec::<&str>::new());
    for query in ["mountan", "mountains", "mountzin", "mountian"] {
        assert_eq!(ids(query, Mode::Fuzzy, 1), ["b"]);
    }
    assert!(ids("mounxxx", Mode::Fuzzy, 1).is_empty());
    assert_eq!(ids("lantern", Mode::Exact, 3), ["a", "b"]);
    assert_eq!(
        s.query("lantern", Mode::Exact, 1, Some("place"), false)[0].id,
        "b"
    );
    assert!(ids("", Mode::Prefix, 10).is_empty());
    assert!(ids("festival", Mode::Exact, 0).is_empty());
}

#[test]
fn previews_never_replace_the_approved_snapshot() {
    let g = fixture();
    let mut s = Search::new(&g);
    s.preview("a", Some("draft words")).unwrap();
    assert!(s.query("draft", Mode::Exact, 3, None, false).is_empty());
    assert!(s.query("draft", Mode::Exact, 3, None, true)[0].draft);
    assert!(s.query("travels", Mode::Exact, 3, None, true).is_empty());
    assert_eq!(s.query("travels", Mode::Exact, 3, None, false)[0].id, "a");
    assert!(s.preview("a", Some("  ")).is_err());
    s.preview("a", Some("second")).unwrap();
    assert!(s.query("draft", Mode::Exact, 3, None, true).is_empty());
    assert_eq!(s.query("rawtoken", Mode::Exact, 3, None, true)[0].id, "a");
    s.preview("a", None).unwrap();
    assert_eq!(s.query("travels", Mode::Exact, 3, None, true)[0].id, "a");
    assert_eq!(g.node("a").unwrap().body, "festival travels");
}

#[test]
fn frequent_results_match_full_ranking_and_bypass_for_drafts_and_filters() {
    use tbrain_core::Node;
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
    let full = s.query("harbor", Mode::Exact, 1500, None, false);
    assert_eq!(full[0].id, "1460");
    for k in [1, 10, 100, 101] {
        let top = s.query("Harbor", Mode::Exact, k, None, false);
        assert!(top
            .iter()
            .map(|h| (h.id, h.score))
            .eq(full.iter().take(k).map(|h| (h.id, h.score))));
    }
    s.preview("0", Some("mountain")).unwrap();
    assert_eq!(s.query("harbor", Mode::Exact, 2, None, true)[1].id, "1");
    assert_eq!(s.query("harbor", Mode::Exact, 2, None, false)[1].id, "0");
    assert_eq!(
        s.query("harbor", Mode::Exact, 1, Some("place"), false)[0].id,
        "1499"
    );
    assert_eq!(s.query("harbor!", Mode::Exact, 1, None, false)[0].score, 32);
}

#[test]
fn overlapping_typo_keys_survive_draft_churn() {
    let g = fixture();
    let mut s = Search::new(&g);
    for _ in 0..10 {
        s.preview("a", Some("lanterns seashore")).unwrap();
        s.preview("c", Some("seashore")).unwrap();
        assert_eq!(s.query("seashoe", Mode::Fuzzy, 3, None, true).len(), 2);
        assert!(s.query("seashoe", Mode::Fuzzy, 3, None, false).is_empty());
        s.preview("a", None).unwrap();
        assert_eq!(s.query("seashoe", Mode::Fuzzy, 3, None, true)[0].id, "c");
        s.preview("c", None).unwrap();
        assert!(s.query("seashoe", Mode::Fuzzy, 3, None, true).is_empty());
        assert_eq!(s.query("lantrn", Mode::Fuzzy, 3, None, true).len(), 2);
    }
}
