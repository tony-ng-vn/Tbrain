// Private one-shot child for POST /api/nodes. No command-line payload or retry.
use postgres::types::Type;
use std::{
    env,
    error::Error,
    io::{self, Read},
    process::ExitCode,
};

const STORY: &str = include_str!("../../../../lib/save-story.sql");

fn save() -> Result<(), Box<dyn Error>> {
    if env::var("TBRAIN_STORY_WRITER").as_deref() != Ok("rust") {
        return Err("story writer disabled".into());
    }
    let mut payload = String::new();
    io::stdin().read_to_string(&mut payload)?;
    let row = tbrain_graph::connect()?.query_typed_one(STORY, &[(&payload, Type::TEXT)])?;
    let reply: &str = row.try_get(0)?;
    println!("{reply}");
    Ok(())
}

fn main() -> ExitCode {
    // Only expose the same fixed classes as the web route.
    match save() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => match error
            .downcast_ref::<postgres::Error>()
            .and_then(|e| e.code())
            .map(|c| c.code())
        {
            Some("23503") => ExitCode::from(2),
            Some("23514" | "22P02" | "22P05") => ExitCode::from(3),
            _ => ExitCode::FAILURE,
        },
    }
}
