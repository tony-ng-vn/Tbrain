//! One graph per request byte on a private pipe. No graph data is cached.
use std::{
    error::Error,
    io::{self, Read, Write},
    process::ExitCode,
};

const GRAPH: &str = include_str!("../../../lib/read-graph.sql");

fn serve() -> Result<(), Box<dyn Error>> {
    // EOF cancels even a blocked connect/query if the parent disappears.
    let (send, requests) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        for byte in io::stdin().lock().bytes() {
            if !matches!(byte, Ok(b'G')) || send.try_send(()).is_err() {
                std::process::exit(1);
            }
        }
        std::process::exit(0);
    });
    let mut db = tbrain_graph::connect()?;
    let mut out = io::stdout().lock();
    for () in requests {
        let row = db.query_typed_one(GRAPH, &[])?;
        let json: &str = row.try_get(0)?;
        if json.len() > 128 * 1024 * 1024 {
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
