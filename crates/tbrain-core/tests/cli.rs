use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
};

fn start(args: &[&str]) -> Child {
    Command::new(env!("CARGO_BIN_EXE_tbrain-snapshot"))
        .args(args)
        .stderr(Stdio::piped())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap()
}

#[test]
fn snapshot_session_is_read_only_and_reports_invalid_requests() {
    let mut session = start(&[]);
    let mut input = session.stdin.take().unwrap();
    let snapshot = json!({"nodes":[{"id":"x","title":"Harbor","raw":" first\n","body":"approved","type":""}],"edges":[]});
    for msg in [
        snapshot,
        json!({"op":"preview","id":"x","body":"replacement"}),
        json!({"op":"search","q":"replacement","preview":true}),
        json!({"op":"search","q":"replacement"}),
        json!({"op":"update","raw":"private"}),
        json!({"op":"preview","id":"x","raw":"private"}),
        json!({"op":"node","id":"x"}),
        json!({"op":"neighbors","id":"x"}),
        json!({"op":"path","from":"x","to":"x","hops":0}),
    ] {
        writeln!(input, "{msg}").unwrap();
    }
    drop(input);
    let out = session.wait_with_output().unwrap();
    assert!(out.status.success());
    let data = String::from_utf8(out.stdout).unwrap();
    assert!(!data.contains("private"));
    let rows: Vec<Value> = data
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(rows.len(), 9);
    assert_eq!(rows[0]["ready"], true);
    assert_eq!(rows[1]["saved"], false);
    assert_eq!(rows[2]["hits"][0]["draft"], true);
    assert_eq!(rows[3]["hits"], json!([]));
    assert!(rows[4]["error"].is_string() && rows[5]["error"].is_string());
    assert_eq!(rows[6]["node"]["body"], "approved");
    assert_eq!(rows[6]["node"]["raw"], " first\n");
    assert_eq!(rows[7]["edges"], json!([]));
    assert_eq!(rows[8]["path"], json!([]));
}

#[test]
fn revisions_replace_the_complete_graph_and_fail_closed_across_restarts() {
    let snapshot = |revision, title, why| {
        json!({"load":{"revision":revision,"nodes":[
        {"id":"x","title":title,"raw":"approved","body":"text","type":""},
        {"id":"y","title":"Pier","raw":"pier","body":"text","type":""}],
        "edges":[{"id":"link","source":"x","target":"y","why":why}]}})
    };
    let old = snapshot(1, "Harbor", "The first reason.");
    let next = snapshot(3, "Garden", "The corrected reason.");
    let read = |revision, request| json!({"read":{"revision":revision,"request":request}});
    let search = |revision, text| read(revision, json!({"op":"search","q":text}));
    let mut child = start(&["--revisioned"]);
    let mut replies = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut ask = |packet: Value| -> Value {
        writeln!(child.stdin.as_mut().unwrap(), "{packet}").unwrap();
        serde_json::from_str(&replies.next().unwrap().unwrap()).unwrap()
    };
    assert_eq!(ask(old.clone()), json!({"revision":1,"ready":true}));
    assert_eq!(ask(search(1, "harbor"))["hits"][0]["id"], "x");
    assert_eq!(ask(next.clone()), json!({"revision":3,"ready":true}));
    assert_eq!(ask(search(3, "harbor"))["hits"], json!([]));
    assert_eq!(ask(search(3, "garden"))["hits"][0]["id"], "x");
    let edges = ask(read(3, json!({"op":"neighbors","id":"y"})));
    assert_eq!(edges["revision"], 3);
    assert_eq!(edges["edges"][0]["id"], "link");
    assert_eq!(edges["edges"][0]["why"], "The corrected reason.");
    assert_eq!(
        ask(read(3, json!({"op":"path","from":"y","to":"x","hops":1})))["path"],
        edges["edges"]
    );
    child.kill().unwrap();
    child.wait().unwrap();

    let draft = read(1, json!({"op":"preview","id":"x","body":"private"}));
    let preview = read(1, json!({"op":"search","preview":true,"q":"private"}));
    for packets in [
        vec![search(3, "garden")],
        vec![old.clone(), search(2, "harbor")],
        vec![next.clone(), search(1, "garden")],
        vec![next, old.clone()],
        vec![old.clone(), snapshot(1, "Reused", "New reason.")],
        vec![old.clone(), snapshot(2, "Broken", " ")],
        vec![old.clone(), json!({"op":"node","id":"x"})],
        vec![old.clone(), draft],
        vec![old, preview],
    ] {
        let mut process = start(&["--revisioned"]);
        let mut input = process.stdin.take().unwrap();
        for packet in &packets {
            writeln!(input, "{packet}").unwrap();
        }
        drop(input);
        let out = process.wait_with_output().unwrap();
        assert!(!out.status.success());
        let data = String::from_utf8(out.stdout).unwrap();
        assert_eq!(data.lines().count(), packets.len() - 1);
        let error = String::from_utf8(out.stderr).unwrap();
        assert!(error.contains("fresh snapshot required") && !error.contains("private"));
    }
}
