use tbrain_core::Graph;

const FIXTURE: &str = r#"{
"nodes":[{"id":"a","type":"story","title":"a","body":"first","raw":" first "},
{"id":"b","type":"","title":"b","body":"","raw":"middle"},
{"id":"c","type":"","title":"c","body":"","raw":"last"},
{"id":"d","type":"","title":"d","body":"","raw":"island"}],
"edges":[{"id":"1","source":"b","target":"a","why":" reason one "},
{"id":"2","source":"b","target":"c","why":"reason two"},
{"id":"3","source":"b","target":"b","why":"loop"},
{"id":"4","source":"b","target":"c","why":"parallel"}]}"#;

#[test]
fn follows_only_stated_reasons_and_retains_orientation() {
    let g = Graph::parse(FIXTURE.as_bytes()).unwrap();
    let mut walk = g.walker();
    let edges = g.neighbors("b").unwrap();
    assert_eq!(edges.len(), 4);
    assert!(edges.map(|e| e.id.as_str()).eq(["1", "2", "3", "4"]));
    assert_eq!(g.node("a").unwrap().raw, " first ");
    for _ in 0..5 {
        let path = walk.path("a", "c", 2).unwrap().unwrap();
        assert_eq!(path.len(), 2);
        assert_eq!(path[0].source, "b");
        assert_eq!(path[0].why, " reason one ");
        assert_eq!(path[1].id, "2");
        assert!(walk.path("b", "c", 0).unwrap().is_none());
        assert!(walk.path("a", "c", 1).unwrap().is_none());
        assert!(walk.path("b", "d", 10).unwrap().is_none());
        assert!(walk.path("d", "d", 0).unwrap().unwrap().is_empty());
        assert!(walk.path("d", "missing", 1).is_err());
    }
}
#[test]
fn rejects_incomplete_or_ambiguous_snapshots() {
    for (before, after) in [
        ("reason two", " "),
        ("middle", " "),
        ("middle", "\u{2003}"),
        ("\"id\":\"a\"", "\"id\":\"b\""),
        ("\"id\":\"3\"", "\"id\":\"2\""),
        ("\"target\":\"c\"", "\"target\":\"z\""),
    ] {
        assert!(Graph::parse(FIXTURE.replace(before, after).as_bytes()).is_err());
    }
}
