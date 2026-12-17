// Compare a second search with and without excluding the first hits.
// Either restrict the speaker, or change wording where hints are available.
import assert from "node:assert/strict";
import {readEvidence,searchArchive} from "../../scripts/lib/tbrain-store.mjs";

export async function refine(client,byId,query,retry) {
  const first=retry ? 2 : 3;
  const options=retry ?? {role:"user"};
  const result={};
  for (const arm of ["single","repeat","skip"]) {
    const next=arm!=="single";
    // With no new words, both strategies use ordinary continuation.
    const resume=next && retry && !retry.hints;
    const {hits}=await searchArchive(client,"brain_dev",{query,mode:"episodes",limit:next?3:first+3,
      ...(resume ? {offset:first} : next && options),
      ...(!resume && arm==="skip" && result.first.length && {exclude_episode_ids:result.first})});
    result[arm]=[];
    for (const hit of hits) {
      const p=byId.get(hit.id);
      assert.equal(p.episode,hit.episode_id);
      assert.equal(hit.read.arguments.id,hit.id);
      assert.equal(hit.role,p.speaker==="tony"?"user":p.speaker);
      if (next && options.role) assert.equal(hit.role,options.role);
      const {evidence}=await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0,text_limit:4000});
      assert.equal(evidence.text,p.content.slice(0,4000));
      assert.equal(evidence.role,hit.role);
      result[arm].push(p.i);
    }
    if (!next) result.first=hits.slice(0,first).map(h=>h.episode_id);
  }
  delete result.first;
  const union=result.single.slice(0,first).concat(result.skip);
  assert.equal(new Set(union).size,union.length);
  return result;
}
