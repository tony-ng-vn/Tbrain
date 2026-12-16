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
