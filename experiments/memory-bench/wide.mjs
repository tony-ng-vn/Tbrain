import assert from "node:assert/strict";
import { readEvidence, searchArchive } from "../../scripts/lib/tbrain-store.mjs";

// Read to exhaustion. Check the actual evidence and short page of each
// configuration, then save only positions within this question's history.
export async function measureWide(client,row,byId,blend=false,contextual=false,combined=false,deep=false) {
  async function collect(options) {
    const citations=[];
    const input={query:row.question,mode:"hybrid",...options};
    let offset=0;
    do {
      const page=await searchArchive(client,"brain_dev",{...input,limit:20,offset});
      if (!offset) {
        if (options.contextual) {
          const single=await searchArchive(client,"brain_dev",{...input,limit:1});
          assert.deepEqual(single.hits,page.hits.slice(0,1));
        }
        const first=await searchArchive(client,"brain_dev",{...input,limit:5});
        assert.deepEqual(first.hits,page.hits.slice(0,5));
      }
      for (const hit of page.hits) {
        const p=byId.get(hit.id);
        assert.equal(hit.read.arguments.id,hit.id);
        assert.equal(hit.episode_id,p.episode);
        assert.equal(hit.text,p.content.slice(0,4000));
        assert.equal(hit.role,p.speaker==="tony"?"user":p.speaker);
        const {evidence}=await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0,text_limit:4000});
        assert.equal(evidence.text,hit.text);
        assert.equal(evidence.role,hit.role);
        citations.push([p.i,p.ordinal]);
      }
      offset=page.next_offset;
      assert.ok(offset===null || (offset===citations.length && page.hits.length===20 && offset<80));
    } while (offset!==null);
    return citations;
  }
  const standard=blend ? undefined : await collect({});
  const wide=await collect({wide:true});
  const ranked=await collect(contextual ? {mode:"blend",contextual:true,rerank:combined,deep} : blend ? {mode:"blend",rerank:true} : {wide:true,rerank:true});
  const positions=new Map(wide.map((pair,i)=>[String(pair),i]));
  const order=ranked.map(pair=>positions.get(String(pair)));
  assert.deepEqual(order.map(i=>wide[i]),ranked);
  if (blend) {
    const plain=await collect({mode:"blend"});
    const mixed=plain.map(pair=>positions.get(String(pair)));
    assert.deepEqual(mixed.map(i=>wide[i]),plain);
    return {id:row.question_id,wide,mixed,order};
  }
  return {id:row.question_id,standard,wide,order};
}
