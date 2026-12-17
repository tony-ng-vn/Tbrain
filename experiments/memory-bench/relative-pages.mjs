// Only for the public ConvoMem fixture. Pipe the output into relative-pages.py.
import assert from "node:assert/strict";
import {exploreArchive} from "../../scripts/lib/archive-explore.mjs";

export async function relativePages(client,cases,seed,sample,source) {
  for (const {index,question,conversations,gold} of cases) {
    await client.query("begin");
    try {
      const passages=await seed(client,conversations);
      const wanted=new Set(gold.map(j=>passages[j].id));
      const result={sample,index,needed:wanted.size};
      async function run(options) {
        const page=await exploreArchive(client,"brain_dev",{
          searches:[{mode:"messages",query:question,...options}],view:"cited",text_limit:1500});
        const ids=page.pages[0].matches.map(k=>{
          const p=page.passages[k],episode=page.episodes[p.episode];
          const original=passages.find(m=>m.id===p.id);
          assert.equal(episode.source.id,source);
          assert.equal(episode.episode_id,original.episode);
          assert.equal(p.speaker,original.speaker);
          assert.equal(p.text,original.quote.slice(p.text_offset,p.text_offset+1500));
          return p.id;
        });
        assert.equal(new Set(ids).size,ids.length);
        return {ids,next:page.pages[0].next_offset,text:JSON.stringify(page)};
      }
      const full=await run({limit:10});
      for (const [arm,request] of Object.entries({full:null,three:{limit:3},relative:{limit:10,min_relative_score:0.4}})) {
        const {ids,next,text}=request ? await run(request) : full;
        assert.deepEqual(ids,full.ids.slice(0,ids.length));
        assert.equal(next,ids.length<full.ids.length?ids.length:full.next);
        result[arm]={hits:ids.length,relevant:ids.filter(id=>wanted.has(id)).length,text};
        if (arm==="relative" && ids.length<full.ids.length) {
          assert.ok(ids.length);
          const rest=await run({offset:next,limit:10-ids.length});
          assert.deepEqual(ids.concat(rest.ids),full.ids);
          assert.equal(rest.next,full.next);
          result.continuation=rest.text;
        }
      }
      console.log(JSON.stringify(result));
    } finally {await client.query("rollback");}
  }
}
