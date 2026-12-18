// Isolate the cost of rescoring the same broad matches on a fresh import.
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";
import * as candidate from "../../scripts/lib/tbrain-store.mjs";
import {seed} from "./locomo-fixture.mjs";

const control=await import(pathToFileURL(process.argv[2]+"/scripts/lib/tbrain-store.mjs"));
const {client,close}=await createTbrainTestDatabase();
try {
  // Keep these new rows invisible to automatic statistics collection
  // until both readers have seen the same pre- and post-ANALYZE plans.
  await client.query("begin");
  const words="opal quartz ruby diamond sapphire amber";
  const originals=await seed(client,0,Object.fromEntries(Array.from({length:512},(_,i)=>
    ["session_"+i,[{speaker:"user",text:words+" "+i}]])));
  for (const analyzed of [false,true]) {
    if (analyzed) await client.query("analyze brain_dev.evidence");
    for (const query of ["quartz",words]) {
      const times=[[],[]],statements=[];
      let faster=0;
      for (let i=0;i<20;i++) {
        const pages=[];
        for (const arm of i%2?[1,0]:[0,1]) {
          const api=arm?candidate:control;
          const reader={query(sql,args){statements[arm]={sql,args};return client.query(sql,args);}};
          const start=performance.now();
          pages[arm]=await api.searchArchive(reader,"brain_dev",{mode:"episodes",query,limit:10});
          times[arm].push(performance.now()-start);
        }
        assert.deepEqual(pages[1],pages[0]);
        assert.equal(pages[1].hits.length,10);
        faster+=Number(times[1][i]<times[0][i]);
        for (const hit of pages[1].hits) {
          const p=originals.get(hit.id);
          assert.equal(hit.episode_id,p.episode);
          assert.equal(hit.text,p.text);
          const {evidence}=await candidate.readEvidence(client,"brain_dev",{id:hit.id,context:0});
          assert.equal(evidence.id,hit.id);
          assert.equal(evidence.text,p.text);
          assert.equal(evidence.role,hit.role);
        }
      }
      const scans=p=>[...(p["CTE Name"]==="counts"?[p["Actual Loops"]]:[]),...(p.Plans??[]).flatMap(scans)];
      const counts=[];
      for (const {sql,args} of statements) {
        const {rows}=await client.query("explain (analyze,timing off,format json) "+sql,args);
        counts.push(scans(rows[0]["QUERY PLAN"][0].Plan));
      }
      const [before,after]=times.map(v=>{
        v.sort((a,b)=>a-b);
        return {median:+((v[9]+v[10])/2).toFixed(3),p95:+v[18].toFixed(3)};
      });
      console.log(JSON.stringify({analyzed,query,counts,faster,before,after}));
    }
  }
} finally {
  try {await client.query("rollback");} finally {await close();}
}
