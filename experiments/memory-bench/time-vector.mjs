// Compare real bound parameters and the cost of building rank cache keys.
// Share only question vectors and a repeatable read of the public fixture.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { embedQuery, WEIGHTS_DTYPE } from "../../scripts/lib/embeddings.mjs";
import { searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { inputs, format } from "./probe-bench.mjs";
import { seed } from "./locomo-fixture.mjs";

const [file,log,control,reverse]=process.argv.slice(2);
assert.ok(control && (!reverse || reverse==="--reverse"));
const {conversation,queries,questions}=inputs(file,log);
assert.equal(WEIGHTS_DTYPE,"q8");
const previous=await import(pathToFileURL(resolve(control,"scripts/lib/tbrain-store.mjs")));
const versions=[previous.searchArchive,searchArchive];
assert.notEqual(...versions);
const {client,close}=await createTbrainTestDatabase();
try {
  await client.query("drop index brain_dev.evidence_embedding_idx");
  const known=await seed(client,0,conversation,(t,k)=>format(conversation,t,k));
  await client.query("begin isolation level repeatable read read only");
  for (const [i,query] of queries.entries()) {
    const vector=await embedQuery(query);
    const caches=[new Map(),new Map()];
    const bytes=[],ms=[[],[]];
    const first=(i+Number(!!reverse))%2;
    let baseline;
    for (const pass of [0,1]) {
      for (const j of [first,1-first]) {
        const bound=[];
        const db={query(sql,args){
          bound.push(args[10]);
          return client.query(sql,args);
        }};
        const start=performance.now();
        const result=await versions[j](db,"brain_dev",{query,mode:"passages",limit:10},
          {cache:caches[j],embedQuery:async()=>vector});
        ms[pass][j]=performance.now()-start;
        assert.equal(bound.length,1);
        if (pass) assert.equal(bound[0],undefined);
        else {
          assert.ok(j ? Buffer.isBuffer(bound[0]) : typeof bound[0]==="string");
          bytes[j]=Buffer.byteLength(bound[0]);
        }
        baseline??=result;
        assert.deepEqual(result,baseline);
      }
    }
    const ids=baseline.hits.map(hit=>{
      const p=known.get(hit.id);
      assert.equal(hit.text,p.text);
      return conversation["session_"+p.i][p.j].dia_id;
    });
    console.log(JSON.stringify({q:questions[i].q,first,bytes,ms,ids}));
  }
  await client.query("rollback");
} finally { await close(); }
