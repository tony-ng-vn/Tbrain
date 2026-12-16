import assert from "node:assert/strict";
import pg from "pg";

// Exercise the migrated schema. Roll back each scenario, including setup data.
export async function schemaTests(t) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL_DEV || process.env.DATABASE_URL });
  await client.connect();
  t.after(() => client.end());
  const sql = async (query, ...params) => (await client.query(query, params)).rows;
  function transaction(name, check) {
    return t.test(name, async () => {
      await client.query("begin");
      try { await check(); }
      finally { await client.query("rollback"); }
    });
  }
  // A rejected statement aborts its transaction until we restore the savepoint.
  async function reject(query, params = [], code = "23514") {
    await client.query("savepoint invalid_row");
    await assert.rejects(client.query(query, params), { code }, query + " " + JSON.stringify(params));
    await client.query("rollback to savepoint invalid_row");
  }
  async function insertEpisode(raw) {
    const [source] = await sql("insert into brain_dev.sources(kind,label) values ('x',gen_random_uuid()::text) returning id");
    const [episode] = await sql("insert into brain_dev.episodes(source_id,raw) values ($1,$2) returning id", source.id, raw);
    return episode.id;
  }
  return { client, sql, reject, transaction, insertEpisode };
}
