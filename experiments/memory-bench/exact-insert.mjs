// Replay identical committed evidence batches into two empty local test databases.
// The source UUID differs. Episode and passage IDs, positions and text must match.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";
import {seedSessions} from "./public-sessions.mjs";

const databases=[];
try {
  for (let i=0;i<2;i++) databases.push(await createTbrainTestDatabase());
  const [base,extended]=databases.map(d=>d.client);
  await extended.query("begin; set local search_path=brain_dev,public");
  await extended.query(readFileSync(new URL("../../scripts/extended-exact.sql",import.meta.url),"utf8"));
  await extended.query("commit");
  // Prepare the same episodes before interleaving evidence inserts.
  const pending=[];
  const adapter=(client,insert)=>({
    query:(sql,args)=>sql.startsWith("insert into brain_dev.evidence(") ? insert(sql,args) : client.query(sql,args),
  });
  await seedSessions(adapter(extended,(sql,args)=>pending.push([sql,args])),process.argv[2],{batch:2});
  let batch=0;
  const insert=async(sql,args)=>{
    assert.deepEqual(pending.shift(),[sql,args]);
    const n=JSON.parse(args[0]).length,first=batch%2,ms=[];
    for (const side of [first,1-first]) {
      const start=performance.now();
      const result=await databases[side].client.query(sql,args);
      ms[side]=+(performance.now()-start).toFixed(3);
      assert.equal(result.rowCount,n);
    }
    console.log(JSON.stringify({batch:batch++,first,n,ms}));
  };
  const passages=await seedSessions(adapter(base,insert),process.argv[2],{batch:2});
  assert.equal(pending.length,0);
  const results=[];
  for (const {client} of databases) {
    const {rows}=await client.query("select id,episode_id,start_offset,end_offset,quote,speaker from brain_dev.evidence order by id");
    assert.equal(rows.length,passages.length);
    results.push(rows);
  }
  assert.deepEqual(results[0],results[1]);
} finally {
  await Promise.all(databases.map(d=>d.close()));
}
