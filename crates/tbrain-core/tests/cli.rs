use serde_json::{json, Value};
use std::{
    io::Write,
    process::{Command, Stdio},
};
#[test]
fn snapshot_session_is_read_only_and_reports_invalid_requests() {
    let mut session = Command::new(env!("CARGO_BIN_EXE_tbrain-snapshot"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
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
