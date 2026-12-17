// Paired timestamped histories. Compare real pages with the previous
// release and verify every returned citation before looking at labels.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { embedQuery, WEIGHTS_DTYPE } from "../../scripts/lib/embeddings.mjs";
import { load } from "./score.mjs";
import { seed } from "./locomo-fixture.mjs";
import { format } from "./probe-bench.mjs";

const [file,control]=process.argv.slice(2);
assert.ok(file && control,"Supply locomo10.json and either the 3a8b995 checkout or --rerank");
const bytes=readFileSync(file);
assert.equal(createHash("sha256").update(bytes).digest("hex"),"79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4");
assert.equal(WEIGHTS_DTYPE,"q8");
const rerank=control==="--rerank";
const before=rerank ? searchArchive : (await import(pathToFileURL(resolve(control,"scripts/lib/tbrain-store.mjs")))).searchArchive;
if (!rerank) assert.notEqual(before,searchArchive);
const references=rerank ? load("named") : null;
let cursor=0;

for (const [index,{conversation,qa}] of JSON.parse(bytes).entries()) {
  const {client,close}=await createTbrainTestDatabase();
  try {
    await client.query("drop index brain_dev.evidence_embedding_idx");
    for (const key of Object.keys(conversation).filter(k=>/^session_\d+$/.test(k))) {
      conversation[key]=conversation[key].filter(t=>t.text?.trim());
    }
    const known=await seed(client,index,conversation,(t,key)=>format(conversation,t,key));
    for (const [q,{question:query,category,evidence}] of qa.entries()) {
      const vector=await embedQuery(query);
      const search=(reader,brief,offset=0,score=false)=>reader(client,"brain_dev",{
        mode:"passages",query,brief,rerank:score,limit:10-offset,offset,
      },{embedQuery:async()=>vector});
      const {hits}=await search(searchArchive,false);
      assert.equal(hits.length,10);
      const ids=hits.map(hit=>{
        const p=known.get(hit.id);
        assert.equal(hit.read.arguments.id,p.id);
        assert.equal(hit.text,p.text);
        assert.equal(hit.speaker,p.speaker);
        assert.equal(hit.episode_id,p.episode);
        return conversation["session_"+p.i][p.j].dia_id;
      });
      assert.equal(new Set(ids).size,10);
      async function order(reader,score=false) {
        const first=await search(reader,true,0,score);
        const count=first.hits.length;
        const full=[...first.hits];
        if (count<10) {
          assert.equal(first.next_offset,count);
          full.push(...(await search(reader,true,count,score)).hits);
        }
        const positions=full.map(hit=>hits.findIndex(h=>h.id===hit.id));
        assert.deepEqual(positions.toSorted((a,b)=>a-b),hits.map((_,i)=>i));
        assert.deepEqual(full,positions.map(i=>hits[i]));
        return [count,positions];
      }
      const old=await order(before),current=await order(searchArchive,rerank);
      // An unresolved reference cannot earn complete coverage.
      const gold=category===5 ? [] : [...new Set(evidence.flatMap(s=>s.trim().split(/[;\s]+/)))];
      const matches=ids.flatMap((id,i)=>gold.includes(id)?[i]:[]);
      const row={index,q,category,required:gold.length,matches,chars:hits.map(h=>Array.from(h.text).length)};
      if (rerank) {
        const ref=references[cursor++];
        assert.deepEqual({...row,current:old,old:ref.old},ref);
        console.log(JSON.stringify([index,q,...current]));
      } else console.log(JSON.stringify({...row,old,current}));
    }
  } finally { await close(); }
}
if (rerank) assert.equal(cursor,references.length);
