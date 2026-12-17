// Compare a single snapshot with conventional ten-result pages, stopping
// as soon as a page runs out. Timings exclude validation and serialization.
import assert from "node:assert/strict";
import {exploreArchive} from "../../scripts/lib/archive-explore.mjs";

export async function compareDepth(client,search,index,verify) {
  const arms=[];
  for (const i of index%2 ? [1,0] : [0,1]) {
    const pages=[];
    const start=performance.now();
    let offset=0;
    do {
      const result=await exploreArchive(client,"brain_dev",{
        searches:[{...search,offset,limit:i?40:10}]});
      pages.push(result);
      offset=result.pages[0].next_offset;
    } while (offset!==null && offset<40);
    const ms=performance.now()-start;
    const hits=pages.flatMap(page=>page.pages[0].matches.map(k=>page.passages[k]));
    assert.equal(new Set(hits.map(h=>h.id)).size,hits.length);
    arms[i]={hits,offset,calls:pages.length,ms:+ms.toFixed(3),
      bytes:pages.reduce((n,p)=>n+Buffer.byteLength(JSON.stringify(p)),0)};
  }
  const [short,wide]=arms;
  assert.equal(wide.calls,1);
  assert.deepEqual(wide.hits,short.hits);
  assert.equal(wide.offset,short.offset);
  const positions=[];
  for (const h of wide.hits) positions.push(await verify(h));
  const summary=({calls,bytes,ms})=>({calls,bytes,ms});
  return {short:summary(short),wide:summary(wide),positions};
}

export function summarizeDepth(rows) {
  const out={pairs:rows.length,faster:rows.filter(r=>r.short.ms>r.wide.ms).length,
    verified:rows.reduce((n,r)=>n+r.positions.length,0)};
  for (const arm of ["short","wide"]) {
    const times=rows.map(r=>r[arm].ms).sort((a,b)=>a-b);
    const sum=k=>rows.reduce((n,r)=>n+r[arm][k],0);
    out[arm]={calls:sum("calls"),bytes:sum("bytes"),ms:Math.round(sum("ms")),
      median:times[Math.ceil(times.length/2)-1],p95:times[Math.ceil(times.length*0.95)-1]};
  }
  return out;
}

export function summarizeQuestions(rows) {
  assert.equal(rows.length,470);
  assert.equal(new Set(rows.map(r=>r.id)).size,470);
  for (const split of ["dev","reserved","all"]) {
    const group=rows.filter(r=>split==="all" || r.split===split);
    const coverage=[5,10,20,30,40].map(depth=>{
      const complete=group.filter(r=>r.gold.every(i=>r.positions.slice(0,depth).includes(i)));
      return {depth,complete:complete.length,possible_in_five:complete.filter(r=>r.gold.length<=5).length};
    });
    console.log(JSON.stringify({split,...summarizeDepth(group),coverage}));
  }
}
