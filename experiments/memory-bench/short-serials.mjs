// Compare exact lookups on one snapshot in a disposable public-data
// database or the read-only ten-million-passage synthetic fixture.
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {Client} from "pg";
import {exploreArchive} from "../../scripts/lib/archive-explore.mjs";
import {readEvidence} from "../../scripts/lib/tbrain-store.mjs";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";
import {seedSessions} from "./public-sessions.mjs";

const [base,host,port,reverse]=process.argv.slice(2);
const old=await import(pathToFileURL(resolve(base,"scripts/lib/archive-explore.mjs")));
const sample=host==="--public";
assert.ok(sample || (host?.startsWith("/") && +port>0 && +port<=65535));
assert.ok(!reverse || reverse==="--reverse");
const local=sample ? await createTbrainTestDatabase() : null;
const db=local?.client??new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000"});
const groups=new Map();
function add(kind,query) {
  if (!groups.has(kind)) groups.set(kind,new Set());
  groups.get(kind).add(query);
}
try {
  if (sample) {
    const passages=await seedSessions(db,port,{batch:3});
    for (const {content} of passages) {
      for (const [query] of content.matchAll(/\b[A-Za-z]{3,}[0-9]{3,5}\b/g)) add("public",query);
    }
    assert.equal(groups.get("public").size,24);
  } else {
    await db.connect();
    for (let i=0;i<20;i++) {
      add("topic","topic"+(151+37*i));
      add("track","track"+(1111+359*i));
      add("case","case"+(11222+3000*i));
      add("item","item"+(1000021+51000*i));
    }
  }
  await db.query("begin isolation level repeatable read read only");
  if (!sample) assert.equal((await db.query("select count(*) n from brain_dev.evidence")).rows[0].n,"10000000");
  for (const [kind,queries] of groups) {
    const timings=[[],[]];
    let faster=0,checked=0;
    for (const [i,query] of [...queries].entries()) {
      const input={searches:[{query,mode:"exact",limit:40,offset:sample || kind==="item" || i%2?0:5}]};
      const pages=[];
      for (const arm of (i+Number(Boolean(reverse)))%2?[1,0]:[0,1]) {
        const reader=arm?exploreArchive:old.exploreArchive;
        const start=performance.now();
        pages[arm]=await reader(db,"brain_dev",input);
        timings[arm].push(performance.now()-start);
      }
      assert.deepEqual(pages[1],pages[0]);
      faster+=Number(timings[1][i]<timings[0][i]);
      const page=pages[1];
      assert.ok(page.pages[0].matches.length);
      for (const n of page.pages[0].matches) {
        const hit=page.passages[n];
        assert.ok(hit.text.includes(query));
        const {evidence}=await readEvidence(db,"brain_dev",{id:hit.id,text_offset:hit.text_offset,text_limit:180,context:0});
        assert.equal(evidence.id,hit.id);
        assert.equal(evidence.episode_id,hit.episode_id);
        assert.equal(evidence.role,hit.role);
        assert.equal(evidence.text,hit.text);
        checked++;
      }
    }
    const [before,after]=timings.map(values=>{
      const sorted=values.toSorted((a,b)=>a-b);
      return {median:+sorted[Math.ceil(values.length/2)-1].toFixed(3),p95:+sorted[Math.ceil(values.length*.95)-1].toFixed(3)};
    });
    console.log(JSON.stringify({kind,reverse:Boolean(reverse),pairs:queries.size,checked,faster,before,after}));
  }
  await db.query("commit");
} finally {if (local) await local.close(); else await db.end();}
