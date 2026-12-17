// Compare two readers against the same disposable ten-million-passage database.
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {Client} from "pg";
import * as current from "../../scripts/lib/tbrain-store.mjs";

const [host,port,checkout]=process.argv.slice(2);
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const previous=await import(pathToFileURL(resolve(checkout,"scripts/lib/tbrain-store.mjs")));
const client=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
await client.connect();

// Keep the same wrapper for the life of the connection so a capability
// check occurs once, as it does on a resident reader.
let statement;
const db={query(sql,args) { statement={sql,args}; return client.query(sql,args); }};
async function measure(api,input) {
  const start=performance.now();
  const page=await api.searchArchive(db,"brain_dev",input);
  return {ms:performance.now()-start,page,statement};
}

// Measure plan work after timing both arms. Count only full-text heap visits.
async function visits({sql,args}) {
  const {rows}=await client.query("explain (analyze, timing off, format json) "+sql,args);
  let pages=0;
  function walk(node) {
    if (node["Node Type"]==="Bitmap Heap Scan" && node["Relation Name"]==="evidence") {
      pages+=node["Exact Heap Blocks"]+node["Lossy Heap Blocks"];
    }
    for (const child of node.Plans??[]) walk(child);
  }
  walk(rows[0]["QUERY PLAN"][0].Plan);
  return pages;
}

try {
  const {rows:[fixture]}=await client.query(`select count(*) n,
    pg_relation_size(to_regclass('brain_dev.evidence_keyword_fts_idx')) bytes,
    pg_relation_size(to_regclass('brain_dev.evidence_compact_keyword_idx')) compact_bytes from brain_dev.evidence`);
  assert.equal(fixture.n,"10000000");
  if (process.env.TBRAIN_COMPACT_KEYWORDS==="1") assert.ok(+fixture.compact_bytes>0);
  console.log(JSON.stringify(fixture));
  for (const [j,mode] of ["messages","episodes","literal"].entries()) {
    for (const [kind,max] of [["topic",1000],["track",10000],["item",10000000]]) {
      const timings=[[],[]],blocks=[[],[]];
      let checked=0,faster=0;
      for (let i=0;i<20;i++) {
        const query=kind+((811+37*i+199*j)%max);
        const input={mode,query,limit:10};
        const arms=[];
        for (const k of i%2?[1,0]:[0,1]) {
          arms[k]=await measure(k?current:previous,input);
          timings[k].push(arms[k].ms);
        }
        if (process.env.TBRAIN_COMPACT_KEYWORDS==="1") {
          assert.ok(arms[1].statement.sql.includes("keyword_terms_v1(e.id,e.fts)"));
          assert.ok(!arms[0].statement.sql.includes("keyword_terms_v1(e.id,e.fts)"));
        }
        assert.deepEqual(arms[1].page,arms[0].page);
        faster+=Number(arms[1].ms<arms[0].ms);
        assert.equal(arms[1].page.hits.length,kind==="item"?1:10);
        for (const hit of arms[1].page.hits) {
          assert.ok(hit.text.split(" ").includes(query));
          const {evidence}=await current.readEvidence(client,"brain_dev",{...hit.read.arguments,context:0});
          assert.equal(evidence.id,hit.id);
          assert.equal(evidence.text,hit.text);
          assert.equal(evidence.role,hit.role);
          checked++;
        }
        for (const k of [0,1]) blocks[k].push(await visits(arms[k].statement));
      }
      const [base,indexed]=timings.map((a,k)=>{
        const first=a.filter((_,i)=>i%2===k).sort((x,y)=>x-y);
        a.sort((x,y)=>x-y);
        return {first_median_ms:+first[4].toFixed(2),p50_ms:+a[9].toFixed(2),p95_ms:+a[18].toFixed(2),
          median_blocks:blocks[k].sort((x,y)=>x-y)[9]};
      });
      console.log(JSON.stringify({mode,kind,checked,faster,base,indexed}));
    }
  }
} finally {await client.end();}
