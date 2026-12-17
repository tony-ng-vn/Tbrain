import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { uploadSession } from "../lib/session-upload.mjs";

test("only the bound upload grant can append conversation text", async () => {
  const key = "k".repeat(43), source = randomUUID();
  const data = {session:"abc", context:"test", turns:[{speaker:"tony", text:"hello", ts:null}]};
  const pool = {
    query:async (_, [hash]) => ({rows:hash === createHash("sha256").update(key).digest("hex") ? [{source_id:source}] : []}),
    connect:async () => ({release(){}})
  };
  let writes = 0;
  const call = (body, token=key, extra={}) => uploadSession(new Request("https://example.org/api/session", {
    method:"POST",headers:{authorization:"Bearer "+token,...extra},body:JSON.stringify(body)
  }),pool,async (_,schema,input) => {
    assert.equal(schema,"public");
    assert.equal(input.source_id,source);
    assert.equal(input.raw.slice(input.evidence[0].start_offset,input.evidence[0].end_offset),"hello");
    writes++;
    return {state:"committed",evidence_count:1,seen_count:0,replayed:false};
  });
  assert.equal((await call(data,"x".repeat(43))).status,401);
  assert.equal((await call(data,key,{origin:"https://other.example"})).status,401);
  for (const invalid of [{source_id:randomUUID()},{session:"abc:sync:other"},{turns:[]},{turns:[{speaker:"tool",text:"secret",ts:null}]}]) {
    assert.equal((await call({...data,...invalid})).status,400);
  }
  assert.equal(writes,0);
  assert.equal((await call(data)).status,200);
  assert.equal(writes,1);
});
