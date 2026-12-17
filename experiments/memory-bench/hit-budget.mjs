import assert from "node:assert/strict";
import {exploreArchive} from "../../scripts/lib/archive-explore.mjs";
import {searchArchive} from "../../scripts/lib/tbrain-store.mjs";

// Each question has its own corpus. Scope it to one source within the batch.
// Neither labels nor question categories are passed to the retrieval code.
export async function replayBudget(client,cases,seed,sample) {
  const stats=[2,5].map(depth=>({sample,depth,questions:cases.length,positions:0,
    fixed:{hits:0,relevant:0,complete:0,precision:0},shared:{hits:0,relevant:0,complete:0,precision:0},
    even:{hits:0,relevant:0,complete:0,precision:0},gained:0,lost:0,continuations:0}));
  for (let start=0;start<cases.length;start+=8) {
    await client.query("begin");
    try {
      const group=cases.slice(start,start+8);
      const searches=[],controls=[];
      for (const [i,item] of group.entries()) {
        const {source,passages}=await seed(item.conversations,i);
        const request={query:item.question,source_id:source,mode:"messages",limit:10};
        searches.push(request);
        const result=await searchArchive(client,"brain_dev",request);
        const ids=result.hits.map(h=>h.id);
        controls.push({ids,passages,gold:new Set(item.gold.map(j=>passages[j].id)),next:result.next_offset});
      }
      for (const s of stats) {
        const hit_budget=group.length*s.depth;
        const page=await exploreArchive(client,"brain_dev",{searches,hit_budget,view:"cited",text_limit:1500});
        // Redistribute unused fixed slots in input order as a second
        // control, matching the exact number of results across the group.
        const even=group.map(()=>0);
        let left=hit_budget;
        for (let pos=0;pos<10;pos++) for (const [i,c] of controls.entries()) {
          if (left && pos<c.ids.length) {even[i]++;left--;}
        }
        assert.equal(page.pages.flatMap(p=>p.matches).length,hit_budget-left);
        for (const [i,{matches,next_offset}] of page.pages.entries()) {
          const {ids,passages,gold,next}=controls[i];
          const chosen=matches.map(index=>{
            const p=page.passages[index],episode=page.episodes[p.episode];
            const original=passages.find(r=>r.id===p.id);
            assert.equal(episode.source.id,searches[i].source_id);
            assert.equal(episode.episode_id,original.episode);
            assert.equal(p.text,original.quote.slice(p.text_offset,p.text_offset+1500));
            assert.equal(p.speaker,original.speaker);
            return p.id;
          });
          assert.deepEqual(chosen,ids.slice(0,chosen.length));
          assert.equal(next_offset,chosen.length<ids.length?chosen.length:next);
          if (chosen.length<ids.length) {
            const rest=await exploreArchive(client,"brain_dev",{
              searches:[{...searches[i],offset:next_offset,limit:10-chosen.length}]});
            assert.deepEqual(rest.pages[0].matches.map(j=>rest.passages[j].id),ids.slice(chosen.length));
            assert.equal(rest.pages[0].next_offset,next);
            s.continuations++;
          }
          s.positions+=ids.length;
          function score(arm,positions) {
            const found=positions.filter(id=>gold.has(id)).length;
            arm.hits+=positions.length;
            arm.relevant+=found;
            arm.precision+=found/Math.max(1,positions.length);
            arm.complete+=Number(found===gold.size);
            return found===gold.size;
          }
          score(s.even,ids.slice(0,even[i]));
          const before=score(s.fixed,ids.slice(0,s.depth)),after=score(s.shared,chosen);
          s.gained+=Number(!before&&after);
          s.lost+=Number(before&&!after);
        }
      }
    } finally {await client.query("rollback");}
  }
  for (const s of stats) {
    for (const arm of [s.fixed,s.shared,s.even]) arm.precision=+(100*arm.precision/s.questions).toFixed(3);
    console.log(JSON.stringify(s));
  }
}
