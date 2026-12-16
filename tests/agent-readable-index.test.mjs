import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { runEmbeddingSweep } from "../scripts/embed-sweep.mjs";
import { indexStatus } from "../scripts/lib/index-status.mjs";
import { recall } from "../scripts/recall.mjs";

const unit = [1, ...Array(767).fill(0)];
const schema = "brain_dev";

async function fixture(t, vector = null) {
  const { client, url } = await isolatedDatabase(t);
  const { id } = (await client.query(`insert into brain_dev.nodes(type,title,raw,body,embedding)
    values('story','Lighthouse','  verbatim  ','Initial reading',$1::vector) returning id`,
  [vector && JSON.stringify(vector)])).rows[0];
  const edit = (body, target = id) => execFileSync(process.execPath, ["scripts/brain.mjs", "set-readable", target], {
    env: { ...process.env, DATABASE_URL: url, DATABASE_URL_DEV: url, BRAIN_SCHEMA: schema, TBRAIN_TRACE: "0" },
    input: JSON.stringify({ body, raw: "must not replace raw" }), timeout: 10000, stdio: "pipe",
  });
  const status = async () => (await indexStatus(client, schema)).nodes;
  const read = async () => (await client.query("select * from brain_dev.nodes where id=$1", [id])).rows[0];
  const find = async question => (await recall(question, { client, schema, layer: "nodes", embedQuery: async () => unit })).hits;
  const sweep = (embed = async () => [unit]) => runEmbeddingSweep(client, { schema, limit: 1, embed });
  return { client, edit, status, read, find, sweep, id };
}

test("an approved edit invalidates the vector and remains searchable immediately", async t => {
  const { edit, status, read, find, sweep, id } = await fixture(t);
  assert.equal((await sweep()).nodes, 1);
  assert.equal((await find("saxophone"))[0]?.node_id, id);
  const before = await read();
  edit("Initial reading");
  assert.deepEqual(await read(), before);
  const body = "  Cerulean harbor\r\n\"Caf\u00e9\"  ";
  const receipt = JSON.parse(edit(body));
  const after = await read();
  assert.deepEqual(receipt, { id, title: before.title, body, reading_revision: after.reading_revision });
  assert.equal(after.body, body);
  assert.equal(after.embedding, null);
  assert.equal(after.embedding_config, null);
  assert.equal(after.raw, before.raw);
  assert.equal(after.raw, "  verbatim  ");
  assert.equal(BigInt(after.reading_revision), BigInt(before.reading_revision) + 1n);
  assert.equal((await status()).pending, 1);
  assert.equal((await find("cerulean harbor"))[0]?.node_id, id);
  assert.deepEqual(await find("saxophone"), []);
  assert.equal((await sweep()).nodes, 1);
  assert.equal((await status()).pending, 0);
});

test("a sweep that read an earlier revision cannot write its paused result", async t => {
  const { edit, status, read, sweep } = await fixture(t);
  let calls = 0;
  const result = await sweep(async ([input]) => {
    assert.match(input, /Initial reading/);
    calls++;
    edit("New reading");
    edit("Initial reading");
    return [unit];
  });
  assert.equal(result.nodes, 0);
  assert.equal(calls, 1);
  assert.equal((await read()).embedding, null);
  assert.equal((await status()).pending, 1);
});

test("vectors of unknown provenance stay out of recall until repaired", async t => {
  const { client, status, find, sweep, id } = await fixture(t, unit);
  assert.equal((await status()).pending, 1);
  assert.deepEqual(await find("saxophone"), []);
  assert.equal((await sweep()).nodes, 1);
  assert.equal((await find("saxophone"))[0]?.node_id, id);
  await client.query("update brain_dev.nodes set embedding_config='incompatible'");
  assert.equal((await status()).pending, 1);
  assert.deepEqual(await find("saxophone"), []);
});

test("a competing configuration change prevents writeback", async t => {
  const { client, sweep, read, status } = await fixture(t);
  const result = await sweep(async () => {
    await client.query("update brain_dev.nodes set embedding_config='changed-during-sweep'");
    return [unit];
  });
  assert.equal(result.nodes, 0);
  assert.equal((await read()).embedding, null);
  assert.equal((await status()).pending, 1);
});

test("rejected edits preserve both layers and the current index without retry", async t => {
  const { client, edit, read, sweep } = await fixture(t);
  await sweep();
  const before = await read();
  assert.throws(() => edit("  \t"), /non-empty body/);
  assert.throws(() => edit("valid", "00000000-0000-0000-0000-000000000000"), /no node with id/);
  const rust = process.env.TBRAIN_READABLE_WRITER === "rust";
  await client.query(`
    create sequence brain_dev.attempts;
    create function brain_dev.reject_edit() returns trigger language plpgsql as $$
    begin
      if ${rust} and current_setting('application_name') <> 'tbrain-graph' then
        raise exception 'wrong writer';
      end if;
      perform nextval('brain_dev.attempts');
      raise exception '%', new.body;
    end $$;
    create trigger reject_edit before update of body on brain_dev.nodes
    for each row execute function brain_dev.reject_edit()`);
  assert.throws(() => edit("synthetic private text"), error => {
    assert.doesNotMatch(error.stderr.toString(), /synthetic private text/);
    return true;
  });
  const { rows } = await client.query("select last_value, is_called from brain_dev.attempts");
  assert.deepEqual(rows, [{ last_value: "1", is_called: true }]);
  assert.deepEqual(await read(), before);
});
