import assert from "node:assert/strict";
import test from "node:test";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {runChecks} from "./helpers/verify.mjs";

test("verification rejects a remote database before launching any checks",()=>{
  const result=spawnSync(process.execPath,["tests/verify.mjs"],{
    env:{...process.env,DATABASE_URL_DEV:"postgresql://test:secret@remote.invalid/test"},encoding:"utf8",
  });
  assert.equal(result.status,1);
  assert.match(result.stderr,/loopback/);
  assert.doesNotMatch(result.stderr,/secret/);
});

test("verification waits for siblings and retains the failed log without printing it",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"verify-test-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const lines=[];
  await assert.rejects(runChecks(dir,{
    failure:async run=>run(process.execPath,["-e","console.log('only in log');process.exitCode=4"]),
    sibling:async run=>run(process.execPath,["-e","setTimeout(()=>console.log('finished'),100)"]),
  },line=>lines.push(line)),/failure/);
  assert.match(readFileSync(join(dir,"failure.log"),"utf8"),/only in log/);
  assert.match(readFileSync(join(dir,"sibling.log"),"utf8"),/finished/);
  assert.doesNotMatch(lines.join(" "),/only in log/);
});
