import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { sandbox } from "./helpers/transport.mjs";

test("receipt migration rehearses in the sandbox and refuses unauthorized or failed promotion", async t => {
  const { env, sql } = await sandbox(t);
  const migrate = (schema, ...args) => JSON.parse(execFileSync(process.execPath, ["scripts/memory-migrate.mjs", ...args], {
    encoding: "utf8", timeout: 20000, stdio: "pipe", env: { ...env, BRAIN_SCHEMA: schema },
  }));
  const publicTable = () => sql("select to_regclass('public.memory_write_receipts') as name");
  await sql("drop table brain_dev.memory_write_receipts");
  const original = await sql("insert into brain_dev.nodes(type,title,body,raw) values ('note','Migration','Original body','  original raw  ') returning *");
  assert.deepEqual(migrate("brain_dev"), { state: "migrated", schema: "brain_dev" });
  migrate("brain_dev");
  assert.deepEqual(await sql("select * from brain_dev.nodes"), original);
  assert.deepEqual(await sql("select request_id from brain_dev.memory_write_receipts"), []);
  assert.deepEqual(await publicTable(), [{ name: null }]);
  assert.throws(() => migrate("public"), error => /--authorize-production/.test(error.stderr));
  assert.deepEqual(await publicTable(), [{ name: null }]);
  await sql("drop table brain_dev.memory_write_receipts");
  await sql("create view brain_dev.memory_write_receipts as select 'private diagnostic fixture' as secret");
  assert.throws(() => migrate("public", "--authorize-production"), error => {
    assert.match(error.stderr, /Memory receipt migration failed/);
    assert.doesNotMatch(error.stderr, /private diagnostic fixture|postgresql:|create trigger/i);
    return true;
  });
  assert.deepEqual(await publicTable(), [{ name: null }]);
});
