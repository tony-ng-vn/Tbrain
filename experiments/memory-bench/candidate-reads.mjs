// Compare complete pages on the isolated ten-million-passage fixture.
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {Client} from "pg";
import {z} from "zod";
import * as candidate from "../../scripts/lib/tbrain-store.mjs";

const [base,host,port]=process.argv.slice(2);
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const control=await import(pathToFileURL(base+"/scripts/lib/tbrain-store.mjs"));
const db=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
const modes={messages:{mode:"messages"},single:{mode:"episodes"},grouped:{mode:"episodes",per_episode:5}};
await db.connect();
try {
  await db.query("begin isolation level repeatable read read only");
  assert.equal((await db.query("select count(*) n from brain_dev.evidence")).rows[0].n,"10000000");
  // Count evidence scans in ranking alone, excluding page hydration.
  const scans=p=>[...(p["Relation Name"]==="evidence" ? [p["Actual Loops"]] : []),
    ...(p.Plans??[]).flatMap(scans)];
  for (const [group,options] of Object.entries(modes)) {
    const loops=[];
    for (const reader of [control,candidate]) {
      const input=z.strictObject(reader.archiveSearchShape).parse({...options,query:"my track2000 case2000"});
      const {prefix,page,params}=reader.archiveRanking(reader.archiveTables("brain_dev"),input);
      const {rows}=await db.query("explain (analyze,format json) with "+prefix+page+" select * from page",params);
      loops.push(scans(rows[0]["QUERY PLAN"][0].Plan));
    }
    console.log(JSON.stringify({group,loops}));
  }
  for (const reverse of [false,true]) {
    const results=new Map();
    for (let i=0;i<30;i++) {
      const n=5001+i*83;
      const requests=[true,false].flatMap(personal=>Object.entries(modes).map(([name,options])=>({
        group:(personal?"personal-":"neutral-")+name,
        input:{...options,query:(personal?"my ":"")+"track"+n+" case"+n,limit:10,view:"compact"},
      })));
      for (let j=0;j<requests.length;j++) {
        const {group,input}=requests[(i+j)%requests.length];
        if (!results.has(group)) results.set(group,[[],[]]);
        const times=results.get(group),pages=[];
        for (const arm of i%2===Number(reverse)?[0,1]:[1,0]) {
          const search=arm?candidate.searchArchive:control.searchArchive;
          const start=performance.now();
          pages[arm]=await search(db,"brain_dev",input);
          times[arm].push(performance.now()-start);
        }
        assert.deepEqual(pages[1],pages[0]);
        assert.equal(pages[1].hits.length,10);
        for (const hit of pages[1].hits) {
          const {evidence}=await candidate.readEvidence(db,"brain_dev",{id:hit.id,context:0});
          assert.equal(evidence.text,hit.text);
          assert.equal(evidence.id,hit.id);
          assert.equal(evidence.episode_id,hit.episode_id);
          assert.equal(evidence.role,hit.role);
        }
      }
    }
    for (const [group,times] of results) {
      const faster=times[1].filter((ms,i)=>ms<times[0][i]).length;
      const [before,after]=times.map(ms=>{
        ms.sort((a,b)=>a-b);
        return {p50:+ms[14].toFixed(3),p95:+ms[28].toFixed(3)};
      });
      console.log(JSON.stringify({group,reverse,faster,before,after}));
    }
  }
  await db.query("commit");
} finally {await db.end();}
