import pg from "pg";

// Check the migrated schema itself. Each write case gets its own transaction,
// even when the preceding case ended with a failed statement.
export async function schemaTests(t) {
  const connectionString = process.env.DATABASE_URL_DEV || process.env.DATABASE_URL;
  const client = new pg.Client({ connectionString });
  await client.connect();
  t.after(() => client.end());

  function transaction(name, check) {
    return t.test(name, async () => {
      await client.query("begin");
      try {
        await check();
      } finally {
        await client.query("rollback");
      }
    });
  }

  async function insertEpisode(raw) {
    const source = await client.query(
      "insert into brain_dev.sources (kind, label) values ('x', gen_random_uuid()::text) returning id",
    );
    const episode = await client.query(
      "insert into brain_dev.episodes (source_id, raw) values ($1, $2) returning id",
      [source.rows[0].id, raw],
    );
    return episode.rows[0].id;
  }

  return { client, transaction, insertEpisode };
}
