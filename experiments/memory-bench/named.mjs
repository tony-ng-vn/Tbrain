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
import { followupRows } from "./compare-wide-passages.mjs";
import { seed } from "./locomo-fixture.mjs";
import { format } from "./probe-bench.mjs";

const [file,control,checkout]=process.argv.slice(2);
assert.ok(file && control,"Supply locomo10.json and the 3a8b995 checkout, --rerank, --wide, --resume, --followups <e780792 checkout> or --single <1424094 checkout>");
const bytes=readFileSync(file);
assert.equal(createHash("sha256").update(bytes).digest("hex"),"79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4");
assert.equal(WEIGHTS_DTYPE,"q8");
const followups=control==="--followups";
const single=control==="--single";
const paired=followups || single;
if (paired) assert.ok(checkout,"Supply the previous checkout for a paired replay");
const resume=paired || control==="--resume";
const recorded=single ? followupRows() : null;
const replies=followups ? load("reply-orders") : null;
const previous=paired ? (await import(pathToFileURL(resolve(checkout,"scripts/lib/tbrain-store.mjs")))).searchArchive : null;
if (paired) assert.notEqual(previous,searchArchive);
const wide=resume || control==="--wide";
const depth=wide?20:10;
const rerank=wide || control==="--rerank";
const prior=wide?load("brief-support"):null;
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
    if (resume) await client.query("begin isolation level repeatable read read only");
    for (const [q,{question:query,category,evidence}] of qa.entries()) {
      const vector=await embedQuery(query);
      const cache=resume ? new Map() : null;
      const search=(reader,brief,offset=0,score=false,widen=false)=>reader(client,"brain_dev",{
        mode:"passages",query,brief,rerank:score,wide:widen,limit:brief && !offset ? 10 : depth-offset,offset,
      },{embedQuery:async()=>vector,cache:widen && reader===searchArchive ? cache : null});
      const {hits}=await search(searchArchive,false);
      assert.equal(hits.length,depth);
      const identify=hit=>{
        const p=known.get(hit.id);
        assert.equal(hit.read.arguments.id,p.id);
        assert.equal(hit.text,p.text);
        assert.equal(hit.speaker,p.speaker);
        assert.equal(hit.episode_id,p.episode);
        return conversation["session_"+p.i][p.j].dia_id;
      };
      const ids=hits.map(identify);
      assert.equal(new Set(ids).size,depth);
      async function readPages(reader,score,widen) {
        const first=await search(reader,true,0,score,widen);
        if (widen && resume && reader===searchArchive) {
          assert.deepEqual(await search(reader,true,0,score,widen),first);
          assert.equal(cache.size,1);
        }
        const count=first.hits.length;
        const full=[...first.hits];
        if (count<depth) {
          assert.equal(first.next_offset,count);
          full.push(...(await search(reader,true,count,score,widen)).hits);
        }
        return [count,full];
      }
      async function order(reader,score=false,widen=false) {
        const [count,full]=await readPages(reader,score,widen);
        if (widen) {
          // The second batch may contain new citations. Number them
          // after the original ten in order of appearance in the result.
          const extra=full.filter(hit=>!hits.slice(0,10).some(h=>h.id===hit.id));
          assert.equal(extra.length,10);
          hits.splice(10,10,...extra);
          ids.splice(10,10,...extra.map(identify));
          assert.equal(new Set(ids).size,depth);
        }
        const positions=full.map(hit=>hits.findIndex(h=>h.id===hit.id));
        assert.deepEqual(positions.toSorted((a,b)=>a-b),hits.map((_,i)=>i));
        assert.deepEqual(full,positions.map(i=>hits[i]));
        return [count,positions];
      }
      // An unresolved reference cannot earn complete coverage.
      const gold=category===5 ? [] : [...new Set(evidence.flatMap(s=>s.trim().split(/[;\s]+/)))];
      if (single) {
        // Compare cold and resumed wide reads against the previous release.
        // Also pin the ordinary reader's first ten to the recorded ranking.
        const [history,question,size,positions]=prior[cursor++];
        assert.deepEqual([history,question],[index,q]);
        const [ordinary,plain]=await order(searchArchive,true);
        assert.deepEqual(plain.slice(0,10),positions);
        const [count,full]=await readPages(searchArchive,true,true);
        const [oldCount,original]=await readPages(previous,true,true);
        assert.equal(oldCount,size);
        assert.ok(count===size || (size===2 && count===1));
        assert.equal(ordinary,count);
        assert.equal(full.length,depth);
        assert.deepEqual(full,original);
        // The offline report reuses the pinned lengths and labels.
        // Verify them in result order before recording just the cutoff.
        const ref=recorded[cursor-1],ranks=ref.current[1];
        const labels=full.map(identify);
        assert.equal(new Set(labels).size,depth);
        assert.equal(ref.required,gold.length);
        assert.deepEqual(labels.map(id=>gold.includes(id)),ranks.map(i=>ref.matches.includes(i)));
        assert.deepEqual(full.map(h=>Array.from(h.text).length),ranks.map(i=>ref.chars[i]));
        console.log(JSON.stringify([index,q,count]));
        continue;
      }
      const old=await order(before,wide);
      const current=await order(previous??searchArchive,rerank,wide);
      const matches=ids.flatMap((id,i)=>gold.includes(id)?[i]:[]);
      const row={index,q,category,required:gold.length,matches,chars:hits.map(h=>Array.from(h.text).length)};
      if (rerank) {
        const ref=references[cursor++];
        if (wide) {
          const [history,question,size,positions]=prior[cursor-1];
          assert.deepEqual([index,q],[history,question]);
          assert.deepEqual(old,[size,positions.concat([10,11,12,13,14,15,16,17,18,19])]);
          assert.equal(current[0],size);
          assert.deepEqual(current[1].slice(0,2),positions.slice(0,2));
          assert.deepEqual({...row,chars:row.chars.slice(0,10),matches:matches.filter(j=>j<10)},
            {index:ref.index,q:ref.q,category:ref.category,required:ref.required,matches:ref.matches,chars:ref.chars});
          const record=[index,q,current[1],matches.filter(j=>j>=10),row.chars.slice(10),
            ...(index===0?[ids.slice(10)]:[])];
          if (followups) {
            assert.deepEqual(record,replies[cursor-1]);
            const [count,full]=await readPages(searchArchive,true,true);
            const original=current[1].map(j=>hits[j]);
            assert.equal(count,size);
            assert.deepEqual(full.slice(0,size),original.slice(0,size));
            const permutation=full.map(h=>original.findIndex(candidate=>candidate.id===h.id));
            assert.deepEqual(permutation.toSorted((a,b)=>a-b),original.map((_,j)=>j));
            assert.deepEqual(full,permutation.map(j=>original[j]));
            console.log(JSON.stringify([index,q,permutation]));
          } else console.log(JSON.stringify(record));
          continue;
        }
        assert.deepEqual({...row,current:old,old:ref.old},ref);
        console.log(JSON.stringify([index,q,...current]));
      } else console.log(JSON.stringify({...row,old,current}));
    }
    if (resume) await client.query("rollback");
  } finally { await close(); }
}
if (rerank) assert.equal(cursor,references.length);
