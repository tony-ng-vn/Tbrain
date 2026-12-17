// The two servers need to see the same committed history. Always use the
// loopback sandbox's disposable database and clean it between questions.
import assert from "node:assert/strict";
import { sandbox } from "../../tests/helpers/transport.mjs";
import { load } from "./score.mjs";

export async function stdioSearch(cases) {
  const sample=load("rerank-batches").filter(r=>r.index==="opening");
  const questions=new Map(cases.map(row=>[row.question_id,row]));
  const expected=new Map(load("events").map(r=>[r.id,r.citations]));
  for (const row of load("discussions")) expected.set(row.id,row.opening);
  let close;
  const {db:{client},start}=await sandbox({after:fn=>{close=fn}});
  try {
    assert.match((await client.query("select current_database() as name")).rows[0].name,/^tbrain_test_[a-f0-9]{32}$/);
    const servers={};
    for (const [mode,workers] of [["serial","0"],["parallel","3"]]) {
      servers[mode]=await start("tbrain-mcp",{EMBEDDING_DTYPE:"q8",TBRAIN_RERANK_WORKERS:workers});
    }
    return {client,close,cases:sample.map(r=>questions.get(r.id)),async measure(row,byId) {
      const {id,n,split}=sample.find(r=>r.id===row.question_id);
      const responses={},times={};
      await client.query("commit");
      for (const mode of n%2 ? ["parallel","serial"] : ["serial","parallel"]) {
        const {call}=servers[mode];
        const startTime=performance.now();
        const page=await call("search_archive",{query:row.question,mode:"hybrid",per_episode:5,rerank:true,limit:5});
        const search=performance.now()-startTime;
        const reads=[];
        for (const h of page.hits) reads.push(await call("read_evidence",{...h.read.arguments,context:0,text_limit:4000}));
        times[mode]=[search,performance.now()-startTime];
        responses[mode]={page,reads};
        assert.equal(page.hits.length,5);
        assert.deepEqual(page.hits.map((hit,i)=>{
          const passage=byId.get(hit.id);
          assert.equal(hit.role,reads[i].evidence.role);
          assert.equal(hit.text,reads[i].evidence.text);
          assert.equal(hit.text,passage.content.slice(0,4000));
          return [passage.i,passage.ordinal];
        }),expected.get(id).slice(0,5),id);
      }
      assert.deepEqual(responses.serial,responses.parallel,id);
      await client.query("delete from brain_dev.evidence; delete from brain_dev.episodes");
      return {id,n,split,hits:5,serial:times.serial,parallel:times.parallel};
    }};
  } catch (error) {
    await close();
    throw error;
  }
}
