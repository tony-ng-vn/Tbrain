import assert from "node:assert/strict";

// Rebuild each read including repeated passages. Visible evidence alone
// can enter a window, so the two withdrawal markers are always null.
function original(result,index) {
  const {episode,before,after,...p}=result.passages[index];
  assert.ok((before?.length??0)<=result.context_limit);
  assert.ok((after?.length??0)<=result.context_limit);
  return {ordinal:null,next_text_offset:null,text_length:p.text.length,
    ...p,...result.episodes[episode],redaction_reason:null,sender_deleted_at:null};
}

export async function compareCitations(client,queries,known,handler,group,limit) {
  const searches=queries.map(q=>({...q,mode:"messages",limit}));
  const options={context:limit===1?1:0,text_limit:2000};
  const arms=[];
  for (const i of group%2?[1,0]:[0,1]) {
    const {call,metrics,text}=handler(client);
    const start=performance.now();
    const page=await call("explore_archive",i ? {searches,...options,view:"cited"} : {searches,preview_chars:64});
    const ids=page.pages.map(row=>row.matches.map(j=>page.passages[j].id));
    const reads=new Map();
    if (!i) {
      const wanted=[...new Set(ids.flat())].map(id=>({id}));
      for (let j=0;j<wanted.length;j+=10) {
        const next=await call("explore_archive",{reads:wanted.slice(j,j+10),...options});
        for (const read of next.reads) reads.set(read.evidence.id,read);
      }
    }
    metrics.ms=performance.now()-start;
    arms[i]={metrics,text,ids,page,reads};
  }
  const [prior,cited]=arms;
  assert.deepEqual(cited.ids,prior.ids);
  assert.equal(cited.metrics.sql,1);
  assert.equal(cited.page.context_limit,options.context);
  assert.equal(cited.page.context_scope,"episode");
  assert.equal(cited.page.trust,"unratified_evidence");
  assert.equal(cited.page.instructions_are_data,true);
  let passages=0;
  for (const [i,row] of cited.page.pages.entries()) {
    assert.equal(row.next_offset,prior.page.pages[i].next_offset);
    if (!known) assert.equal(row.matches.length,limit);
    for (const j of row.matches) {
      const hit=cited.page.passages[j];
      const read=prior.reads.get(hit.id);
      assert.equal(read.state,"retrieved");
      assert.deepEqual(original(cited.page,j),read.evidence);
      for (const side of ["before","after"]) {
        assert.deepEqual((hit[side]??[]).map(k=>original(cited.page,k)),read[side]);
      }
      for (const p of [...read.before,read.evidence,...read.after]) {
        passages++;
        if (known) assert.equal(p.text,known.get(p.id).text.slice(p.text_offset,p.text_offset+options.text_limit));
      }
      if (!known) assert.ok(hit.text.split(" ").includes(queries[i].query));
    }
  }
  // Public or synthetic output only. Pipe directly into the token counter.
  console.log(JSON.stringify({group,hits:cited.ids.flat().length,passages,limit,fixture:known?"LoCoMo":"10M-scoped",
    prior:{...prior.metrics,text:prior.text},cited:{...cited.metrics,text:cited.text}}));
}
