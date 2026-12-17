// Public questions only. Pass the JSON lines directly to opening.py.
import assert from "node:assert/strict";
import {exploreArchive} from "../../scripts/lib/archive-explore.mjs";

export async function openingTrial(client,byId,source,row,split,hints) {
  const search={mode:"episodes",query:row.question,per_episode:5,...(hints && {hints})};
  const first=new Map();
  for (const p of byId.values()) if (!first.has(p.i)) first.set(p.i,p.id);
  const pages={};
  for (const [name,options] of Object.entries({five:{},opening:{opening:true},nearby:{context:1},ten:{}})) {
    const result=await exploreArchive(client,"brain_dev",{view:"cited",text_limit:4000,...options,
      searches:[{...search,limit:name==="ten"?10:5}]});
    const ranked=result.pages[0].matches.map(k=>result.passages[k]);
    if (name!=="five") assert.deepEqual(ranked.slice(0,5).map(p=>p.id),pages.five.ranked);
    for (const p of ranked) if (name==="opening") {
      const start=result.passages[p.opening];
      assert.equal(start.id,first.get(byId.get(p.id).i));
      assert.equal(start.text_offset,0);
    }
    const positions=new Set();
    for (const p of result.passages) {
      const original=byId.get(p.id);
      const episode=result.episodes[p.episode];
      assert.equal(episode.source.id,source);
      assert.equal(episode.episode_id,original.episode);
      assert.equal(p.role,original.speaker==="tony"?"user":original.speaker);
      assert.equal(p.text,original.content.slice(p.text_offset,p.text_offset+4000));
      positions.add(original.i+"/"+original.ordinal);
    }
    pages[name]={positions,ranked:ranked.map(p=>p.id),text:JSON.stringify(result)};
  }
  // Score only after collecting all responses. Session and turn labels can differ.
  const gold=row.haystack_sessions.flatMap((session,i)=>session.flatMap((m,j)=>m.has_answer?[i+"/"+j]:[]));
  assert.ok(gold.length);
  const arms={};
  for (const [key,{positions,text}] of Object.entries(pages)) {
    const relevant=gold.filter(p=>positions.has(p)).length;
    arms[key]={passages:positions.size,relevant,complete:Number(relevant===gold.length),text};
  }
  console.log(JSON.stringify({id:row.question_id,split,needed:gold.length,arms}));
}
