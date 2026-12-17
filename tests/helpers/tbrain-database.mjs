import { after } from "node:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { makeClient } from "../../scripts/brain.mjs";
import { connectionEnvironment } from "../../scripts/tbrain-backup.mjs";

export async function emptyTestDatabase(databaseUrl, restore = false) {
  const settings = connectionEnvironment(databaseUrl);
  if (!["localhost", "127.0.0.1", "::1"].includes(settings.PGHOST)) {
    throw new Error("Tbrain integration tests require an explicit loopback DATABASE_URL_DEV.");
  }
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = "/postgres";
  const name = `tbrain_${restore ? "restore" : "test"}_${randomUUID().replaceAll("-", "")}`;
  if (!/^tbrain_(test|restore)_[a-f0-9]{32}$/.test(name)) throw new Error("Invalid disposable database name.");
  const isolatedUrl = new URL(adminUrl);
  isolatedUrl.pathname = `/${name}`;
  const admin = makeClient({ connectionString: adminUrl.href });
  let created = false;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      // Callers close their server processes first; never force-kill unknown clients.
      if (created) await admin.query(`drop database "${name}"`);
    } finally { await admin.end(); }
  };
  try {
    await admin.connect();
    await admin.query(`create database "${name}" template template0`);
    created = true;
    return { url: isolatedUrl.href, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function createTbrainTestDatabase(databaseUrl = process.env.DATABASE_URL_DEV) {
  const database = await emptyTestDatabase(databaseUrl);
  const client = makeClient({ connectionString: database.url });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try { await client.end(); } finally { await database.close(); }
  };
  try {
    await client.connect();
    await client.query("create schema brain_dev");
    for (const script of ["schema.sql", "tbrain-schema.sql", "memory-schema.sql", "session-schema.sql", "recall-schema.sql", "page-indexes.sql", "scale-schema.sql", "export-pages.sql"]) {
      const sql = await readFile(new URL(`../../scripts/${script}`, import.meta.url), "utf8");
      await client.query("begin");
      try {
        await client.query("set local search_path to brain_dev, public");
        await client.query(sql);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    }
    return { url: database.url, client, close };
  } catch (error) {
    await close();
    throw error;
  }
}

// Use explicit lifecycle management instead when child processes must close first.
export async function isolatedDatabase(t) {
  const database = await createTbrainTestDatabase();
  t.after(() => database.close());
  return database;
}

// For serial cases using a single connection and no commit boundaries.
// Keep true commit, restart and multi-client checks on isolatedDatabase.
export function transactionFixture() {
  let database;
  after(() => database?.close());
  return async t => {
    database ??= await createTbrainTestDatabase();
    const { client } = database;
    await client.query("begin");
    t.after(() => client.query("rollback"));
    return client;
  };
}

// Observe the actual candidates before ranking or force the per-lane path.
export function laneProbe(client, { fallback = false } = {}) {
  return { async query(sql, args) {
    if (!/ as lane\b/.test(sql)) return client.query(sql, args);
    if (fallback) throw new Error("Synthetic fused query failure");
    const result = await client.query(sql, args);
    this.rows = result.rows;
    return result;
  } };
}
