//! Private, serialized POST /api/nodes writes. Never replay after a disconnect.
use postgres::types::Type;
use std::{
    env,
    error::Error,
    io::{self, BufRead, Write},
    process::ExitCode,
};

const STORY: &str = include_str!("../../../../lib/save-story.sql");

fn serve() -> Result<(), Box<dyn Error>> {
    if env::var("TBRAIN_STORY_WRITER").as_deref() != Ok("rust") {
        return Err("story writer disabled".into());
    }
    let mut db = tbrain_graph::connect()?;
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut payload = String::new();
    while input.read_line(&mut payload)? != 0 {
        if !payload.ends_with('\n') {
            return Err("incomplete request".into());
        }
        match db.query_typed_one(STORY, &[(&payload, Type::TEXT)]) {
            Ok(row) => {
                // json_agg can insert whitespace between rows. User newlines
                // are already JSON-escaped and must remain byte-for-byte intact.
                let reply: &str = row.try_get(0)?;
                writeln!(output, "{}", reply.replace('\n', ""))?;
            }
            Err(error) => match error.code().map(|c| c.code()) {
                Some("23503") => writeln!(output, "23503")?,
                Some("23514" | "22P02" | "22P05") => writeln!(output, "23514")?,
                _ => return Err(error.into()),
            },
        }
        output.flush()?;
        payload.clear();
    }
    Ok(())
}

fn main() -> ExitCode {
    if serve().is_ok() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
