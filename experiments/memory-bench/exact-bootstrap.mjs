// Use a disposable scale fixture with the standard trigram index only.
// Build the optional index inside a savepoint and roll it back every time.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Client} from "pg";
import {seedSessions} from "./public-sessions.mjs";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";
import {remoteMcp,randomToken} from "../../lib/cloud-mcp.mjs";
import {archiveStatus} from "../../scripts/lib/tbrain-store.mjs";

process.env.BRAIN_SCHEMA="brain_dev";
const [host,port,flag]=process.argv.slice(2);
assert.ok(!flag || flag==="--extended");
const extended=flag==="--extended";
const sample=host==="--public";
assert.ok(sample || (host?.startsWith("/") && +port>0 && +port<=65535));
const local=sample ? await createTbrainTestDatabase() : null;
const db=local?.client??new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000"});
const sql=readFileSync(new URL("../../scripts/exact-search.sql",import.meta.url),"utf8");
const origin="https://synthetic.invalid",key=randomToken();
let sqlMs=0,plan;
const pool={
  async query(){return {rows:[{capture:false,client_id:"test"}]};},
  async connect(){return {release(){},async query(...args){
    if (args[0].includes("strpos(e.quote,")) plan=args[0].includes("octet_length(e.quote)>8192");
    const start=performance.now();
    const result=await db.query(...args);
    sqlMs+=performance.now()-start;
    return result;
  }};},
};
async function call(name,args) {
  const request=new Request(origin+"/api/mcp",{method:"POST",headers:{Authorization:"Bearer "+key,
    "Content-Type":"application/json",Accept:"application/json, text/event-stream"},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})});
  const {result}=await (await remoteMcp(request,pool,{TBRAIN_ORIGIN:origin})).json();
  assert.ok(result?.structuredContent && !result.isError,name);
  return result.structuredContent;
}

async function run(query,indexed) {
  await db.query("savepoint arm");
  const start=performance.now();
  process.env.TBRAIN_EXTENDED_EXACT=extended && indexed ? "1" : "0";
  if (!extended && indexed) await db.query(sql);
  const build=performance.now()-start;
  const status=await archiveStatus(db,"brain_dev");
  assert.deepEqual(status.exact_search_indexes,{quote_prefix:true,long_quotes:extended || indexed});
  sqlMs=0;
  plan=undefined;
  const t=performance.now();
  const page=await call("search_archive",{mode:"exact",limit:5,query});
  const search=performance.now()-t;
  assert.equal(plan,extended && indexed);
  assert.equal(page.hits.length,1);
  assert.equal(page.next_offset,null);
  const [hit]=page.hits;
  assert.ok(hit.text.includes(query));
  const {evidence}=await call("read_evidence",{...hit.read.arguments,context:0});
  const total=performance.now()-t;
  assert.equal(evidence.id,hit.id);
  assert.equal(evidence.text,hit.text);
  assert.equal(evidence.role,hit.role);
  await db.query("rollback to arm; release arm");
  return {search,total,sqlMs,build,hit,evidence};
}
if (!sample) await db.connect();
try {
  let queries=Array.from({length:10},(_,i)=>"item"+(1351763+i*798163));
  if (sample) {
    // Recreate the old state in the throwaway database only.
    if (!extended) await db.query("drop index brain_dev.evidence_long_quote_idx");
    const passages=await seedSessions(db,port,{batch:extended ? 2 : 1});
    queries=[];
    for (const offset of extended?[1984,2200,8400]:[1984]) {
      const selected=[];
      for (const {content} of passages) {
        const chars=Array.from(content);
        if (chars.length<offset+(extended?32:46)) continue;
        const q=chars.slice(offset,offset+32).join("").trim();
        if (q.length>=28 && passages.filter(p=>p.content.includes(q)).length===1) selected.push(q);
        if (selected.length===10) break;
      }
      assert.equal(selected.length,10);
      queries.push(...selected);
    }
    console.error({n:passages.length,long:passages.filter(p=>Buffer.byteLength(p.content)>2000).length});
  } else assert.equal((await db.query("select count(*) n from brain_dev.evidence")).rows[0].n,"10000000");
  await db.query("begin isolation level repeatable read");
  if (extended) {
    const start=performance.now();
    await db.query(readFileSync(new URL("../../scripts/extended-exact.sql",import.meta.url),"utf8"));
    const build_ms=performance.now()-start;
    const {rows:[indexes]}=await db.query(`select
      pg_relation_size('brain_dev.evidence_medium_quote_trgm_idx') medium_bytes,
      pg_relation_size('brain_dev.evidence_overflow_quote_idx') overflow_bytes,
      pg_relation_size('brain_dev.evidence_quote_trgm_idx') prefix_bytes`);
    console.log(JSON.stringify({build_ms:+build_ms.toFixed(2),...indexes}));
  } else assert.equal((await db.query("select to_regclass('brain_dev.evidence_long_quote_idx') idx")).rows[0].idx,null);
  for (let pass=0;pass<2;pass++) for (let i=0;i<queries.length;i++) {
    const query=queries[i],first=(pass+i)%2,arms=[];
    for (const side of [first,1-first]) arms[side]=await run(query,Boolean(side));
    assert.deepEqual(arms[0].hit,arms[1].hit);
    assert.deepEqual(arms[0].evidence,arms[1].evidence);
    const row={pass,i,first,...(!extended && {build:+arms[1].build.toFixed(3)})};
    for (const metric of ["search","total","sqlMs"]) row[metric]=arms.map(a=>+a[metric].toFixed(3));
    console.log(JSON.stringify(row));
  }
} finally {await db.query("rollback");if (local) await local.close(); else await db.end();}
