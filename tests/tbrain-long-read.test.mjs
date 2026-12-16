import test from "node:test";
import assert from "node:assert/strict";
import { sandbox } from "./helpers/transport.mjs";
import { readSource } from "../scripts/lib/tbrain-store.mjs";

test("long source continuation positions are readable through storage, MCP and CLI", async t => {
  const { db, start, sql, portable } = await sandbox(t);
  const original = "source ".repeat(720000) + "source ending";
  const [source] = await sql("insert into brain_dev.sources(kind,label) values ('test','long read') returning id");
  const [{ id }] = await sql("insert into brain_dev.episodes(source_id,raw) values ($1,$2) returning id", source.id, original);
  const { call } = await start("tbrain-mcp");
  const readers = {
    storage: args => readSource(db.client, "brain_dev", args),
    mcp: args => call("read_source", args),
    cli: args => portable(["source", id, "--offset", String(args.offset), "--limit", String(args.limit)]),
  };
  for (const [name, read] of Object.entries(readers)) await t.test(name, async () => {
    let offset = 5000000, joined = "";
    do {
      const page = await read({ id, offset, limit: 12000 });
      assert.equal(page.text, original.slice(offset, offset + 12000));
      assert.ok(page.next_offset === null || page.next_offset > offset);
      joined += page.text;
      offset = page.next_offset;
    } while (offset !== null);
    assert.equal(joined, original.slice(5000000));
  });
  for (const args of [{ offset: -1 }, { offset: Number.MAX_SAFE_INTEGER + 1 }, { limit: 12001 }]) {
    await call("read_source", { id, ...args }, true);
  }
});
