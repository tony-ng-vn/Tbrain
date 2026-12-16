// Private one-shot child of scripts/brain.mjs set-readable. Never retry a write.
use postgres::types::Type;
use std::{
    env,
    error::Error,
    io::{self, Read},
    process::ExitCode,
};

fn edit() -> Result<ExitCode, Box<dyn Error>> {
    let schema = env::var("BRAIN_SCHEMA")?;
    if env::var("TBRAIN_READABLE_WRITER").as_deref() != Ok("rust")
        || schema.is_empty()
        || !schema
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
    {
        return Err("invalid writer configuration".into());
    }
    let mut payload = String::new();
    io::stdin().read_to_string(&mut payload)?;
    // Parse the complete frame before updating. Only body can ever be assigned.
    // The recall migration's trigger invalidates vectors and advances the revision.
    let sql = format!(
        r#"update "{schema}".nodes n set body = edit->>'body'
        from (select $1::text::jsonb as edit) input
        where n.id = (edit->>'id')::uuid and jsonb_typeof(edit->'body') = 'string'
          and edit->>'body' ~ '[^[:space:]]'
        returning json_build_object('id', id, 'title', title, 'body', body,
          'reading_revision', reading_revision::text)::text"#
    );
    let Some(row) = tbrain_graph::connect()?.query_typed_opt(&sql, &[(&payload, Type::TEXT)])?
    else {
        return Ok(ExitCode::from(2));
    };
    let receipt: &str = row.try_get(0)?;
    println!("{receipt}");
    Ok(ExitCode::SUCCESS)
}

fn main() -> ExitCode {
    edit().unwrap_or(ExitCode::FAILURE)
}
