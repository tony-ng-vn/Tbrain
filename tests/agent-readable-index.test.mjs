import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { recall } from "../scripts/recall.mjs";

const schema = "brain_dev";

async function fixture(t) {
  const { client, url } = await isolatedDatabase(t);
  const { id } = (await client.query(`insert into brain_dev.nodes(type,title,raw,body)
    values('story','Lighthouse','  verbatim  ','Initial reading') returning id`)).rows[0];
  const edit = (body, target = id) => execFileSync(process.execPath, ["scripts/brain.mjs", "set-readable", target], {
    env: { ...process.env, DATABASE_URL: url, DATABASE_URL_DEV: url, BRAIN_SCHEMA: schema, TBRAIN_TRACE: "0" },
    input: JSON.stringify({ body, raw: "must not replace raw" }), timeout: 10000, stdio: "pipe",
  });
  const read = async () => (await client.query("select * from brain_dev.nodes where id=$1", [id])).rows[0];
  const find = async question => (await recall(question, { client, schema, layer: "nodes" })).hits;
  return { client, edit, read, find, id };
}

test("an approved edit remains searchable immediately", async t => {
  const { edit, read, find, id } = await fixture(t);
  const before = await read();
  edit("Initial reading");
  assert.deepEqual(await read(), before);
  const body = "  Cerulean harbor\r\n\"Caf\u00e9\"  ";
  const receipt = JSON.parse(edit(body));
  const after = await read();
  assert.deepEqual(receipt, { id, title: before.title, body, reading_revision: after.reading_revision });
  assert.equal(after.body, body);
  assert.equal(after.raw, before.raw);
  assert.equal(after.raw, "  verbatim  ");
  assert.equal(BigInt(after.reading_revision), BigInt(before.reading_revision) + 1n);
  assert.equal((await find("cerulean harbor"))[0]?.node_id, id);
  assert.deepEqual(await find("saxophone"), []);
});

test("rejected edits preserve both layers and the current index without retry", async t => {
  const { client, edit, read } = await fixture(t);
  const before = await read();
  assert.throws(() => edit("  \t"), /non-empty body/);
  assert.throws(() => edit("valid", "00000000-0000-0000-0000-000000000000"), /no node with id/);
  await client.query(`
    create sequence brain_dev.attempts;
    create function brain_dev.reject_edit() returns trigger language plpgsql as $$
    begin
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
