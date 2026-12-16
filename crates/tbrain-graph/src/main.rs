//! Private pipe. G reads the graph, C takes a bounded, length-prefixed search.
use std::{
    error::Error,
    io::{self, Read, Write},
    process::ExitCode,
};

const GRAPH: &str = include_str!("../../../lib/read-graph.sql");

const CONTEXT: &str = concat!(
    "select row_to_json(ctx)::text from (",
    include_str!("../../../lib/read-context.sql"),
    ") ctx"
);

fn terms(input: &mut impl Read) -> Option<String> {
    let mut size = [0; 2];
    input.read_exact(&mut size).ok()?;
    let len = usize::from(u16::from_be_bytes(size));
    if len > 8192 {
        return None;
    }
    let mut bytes = vec![0; len];
    input.read_exact(&mut bytes).ok()?;
    String::from_utf8(bytes).ok()
}

fn serve() -> Result<(), Box<dyn Error>> {
    // EOF cancels even a blocked connect/query if the parent disappears.
    let (send, requests) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        let mut opcode = [0];
        while let Ok(1) = input.read(&mut opcode) {
            let request = match opcode[0] {
                b'G' => None,
                b'C' => Some(terms(&mut input).unwrap_or_else(|| std::process::exit(1))),
                _ => std::process::exit(1),
            };
            if send.try_send(request).is_err() {
                std::process::exit(1);
            }
        }
        std::process::exit(0);
    });
    let mut db = tbrain_graph::connect()?;
    let mut out = io::stdout().lock();
    for request in requests {
        let (row, limit) = match request {
            Some(query) => (
                db.query_typed_one(CONTEXT, &[(&query, postgres::types::Type::TEXT)])?,
                128 * 1024,
            ),
            None => (db.query_typed_one(GRAPH, &[])?, 128 * 1024 * 1024),
        };
        let json: &str = row.try_get(0)?;
        if json.len() > limit {
            return Err("graph exceeds the response limit".into());
        }
        // row_to_json escapes embedded newlines in user text.
        writeln!(out, "{json}")?;
        out.flush()?;
    }
    Ok(())
}

fn main() -> ExitCode {
    // Driver errors may include credentials or graph contents.
    if serve().is_err() {
        eprintln!("Could not read the graph.");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
