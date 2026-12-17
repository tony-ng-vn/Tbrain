// Keep relevance labels and answer markers out of the selection material.
import assert from "node:assert/strict";
import {exploreArchive} from "../../scripts/lib/archive-explore.mjs";
import {readEvidence} from "../../scripts/lib/tbrain-store.mjs";

export async function selectionTrial(client,byId,search,control,index) {
  const socket=client.connection.stream;
  async function compare(request) {
    const metrics=[],pages=[];
    for (const i of index%2 ? [1,0] : [0,1]) {
      const run=i?exploreArchive:control;
      const before=socket.bytesRead;
      const start=performance.now();
      pages[i]=await run(client,"brain_dev",request);
      metrics[i]={ms:performance.now()-start,bytes:socket.bytesRead-before};
      assert.ok(metrics[i].bytes>0);
    }
    assert.deepEqual(pages[1],pages[0]);
    const page=pages[1];
    const hits=page.pages[0].matches.map(i=>page.passages[i]);
    for (const hit of hits) {
      const p=byId.get(hit.id);
      assert.equal(hit.episode_id,p.episode);
      assert.equal(hit.speaker,p.speaker);
      assert.equal(hit.text,p.content.slice(hit.text_offset,hit.text_offset+hit.text.length));
      assert.equal(hit.text_truncated,hit.text.length!==p.content.length);
    }
    return {metrics,hits,page};
  }
  const {metrics,hits,page}=await compare({searches:[search],preview_chars:128});
  const positions=hits.map(hit=>byId.get(hit.id).i);
  assert.equal(new Set(positions).size,positions.length);
  for (const hit of hits) {
    const {evidence}=await readEvidence(client,"brain_dev",{
      id:hit.id,text_offset:hit.text_offset,text_limit:128,context:0,
    });
    assert.equal(evidence.id,hit.id);
    assert.equal(evidence.text,hit.text);
    assert.equal(evidence.role,hit.role);
  }
  const episode_ids=hits.slice(0,5).map(h=>h.episode_id);
  const follow=await compare({searches:[{mode:"browse",episode_ids,limit:40}],preview_chars:128});
  return {query:search.query,positions,page,metrics,browse:follow.metrics,turns:follow.hits.length};
}
