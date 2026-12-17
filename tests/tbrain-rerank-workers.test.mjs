import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { cachedScorer, scoreBatches, scoreViews } from "../scripts/lib/archive-rerank.mjs";
import { batchWorker, workerCount } from "../scripts/lib/archive-workers.mjs";

test("extra CPU workers are opt-in and bounded by four batches",()=>{
  for (const value of [undefined,"","0","-1","1.2","3more","4","100"]) assert.equal(workerCount(value),0);
  for (const value of ["1","2","3"]) assert.equal(workerCount(value),Number(value));
});

function fixture(workers) {
  const batches=[],disposed=[];
  const tokenizer=(qs,{text_pair:batch})=>{
    assert.deepEqual(qs,batch.map(()=>"q"));
    batches.push(batch);
    return {input_ids:{data:batch,dims:[batch.length,1],dispose(){disposed.push(...batch);}}};
  };
  const network=async inputs=>({logits:{data:inputs.input_ids.data}});
  return {tokenizer,network,workers,batches,disposed};
}

test("parallel scoring keeps batch membership, partial batches and input order",async()=>{
  const model=fixture([]);
  const values=Array.from({length:17},(_,i)=>i);
  model.workers[0]=async inputs=>{
    await new Promise(resolve=>setImmediate(resolve));
    return inputs.input_ids.data;
  };
  assert.deepEqual(await scoreBatches(model,"q",values),values);
  assert.deepEqual(model.batches.map(batch=>batch.length),[5,5,5,2]);
  assert.deepEqual(model.disposed.sort((a,b)=>a-b),values);
});

test("a busy or stopped worker uses local inference without sharing requests",async()=>{
  const sent=[];
  class Fake extends EventEmitter {
    postMessage(value){ sent.push(value); }
    ref(){}
    unref(){}
  }
  const thread=new Fake();
  const worker=batchWorker(()=>thread);
  const model=fixture([worker]);
  const values=[1,2,3,4,5,6];
  const first=scoreBatches(model,"q",values);
  const second=scoreBatches(model,"q",[7,8,9,10,11,12]);
  assert.equal(sent.length,1);
  assert.deepEqual(Object.keys(sent[0].input_ids).sort(),["data","dims"]);
  thread.emit("message",[4,5,6,7,8]);
  assert.deepEqual(await first,[4,5,6,7,8,6]);
  assert.deepEqual(await second,[7,8,9,10,11,12]);
  const last=scoreBatches(model,"q",values);
  thread.emit("error",new Error("model failed"));
  thread.emit("exit",1);
  assert.deepEqual(await last,values);
  assert.deepEqual(await scoreBatches(model,"q",values),values);
  assert.equal(sent.length,2);
});

test("invalid worker output falls back and a local failure releases all tensors",async()=>{
  const inputs=[1,2,3,4,5,6];
  for (const reply of [[],[1,2,3,4,NaN],null]) {
    const model=fixture([async()=>reply]);
    assert.deepEqual(await scoreBatches(model,"q",inputs),inputs);
  }
  const model=fixture([async inputs=>{
    await new Promise(resolve=>setImmediate(resolve));
    return inputs.input_ids.data;
  }]);
  model.network=async()=>{throw new Error("model unavailable");};
  await assert.rejects(scoreBatches(model,"q",inputs),/model unavailable/);
  assert.deepEqual(model.disposed.sort((a,b)=>a-b),inputs);
});

test("worker startup and send failures retire that slot without dropping a batch",async()=>{
  const values=[1,2,3,4,5,6];
  for (const beforeStart of [true,false]) {
    let starts=0,terminated=0;
    const worker=batchWorker(()=>{
      starts++;
      if (beforeStart) throw new Error("no threads");
      return Object.assign(new EventEmitter(),{
        postMessage(){throw new Error("thread closed");},
        ref(){},unref(){},terminate(){terminated++;},
      });
    });
    const model=fixture([worker]);
    for (let i=0;i<2;i++) assert.deepEqual(await scoreBatches(model,"q",values),values);
    worker.close();
    assert.equal(starts,1);
    assert.equal(terminated,Number(!beforeStart));
  }
});

test("contextual scoring groups long excerpts in pairs and restores every score to its citation",async()=>{
  const lengths=[3,9,2,5,6,10,4,8,1,7];
  const texts=lengths.map(n=>"x".repeat(n));
  for (let lanes=0;lanes<=3;lanes++) {
    const worker=async inputs=>inputs.input_ids.data.map(s=>s.length);
    const model=fixture(Array(lanes).fill(worker));
    model.network=async inputs=>({logits:{data:await worker(inputs)}});
    assert.deepEqual(await scoreBatches(model,"q",texts,true),lengths);
    const groups=model.batches.map(batch=>batch.map(s=>s.length));
    const original=[[10,9],[8,7],[6,5,4],[3,2,1]];
    assert.deepEqual(groups,lanes<2 ? original : [original[0],original[2],original[1],original[3]]);
    assert.deepEqual(model.disposed.sort(),texts.slice().sort());
  }
});

test("contextual scoring restores ties and short prefixes after worker fallback",async()=>{
  const texts=["a","bbb","ccc","d","ee","ff","g","hh"];
  for (let n=2;n<=texts.length;n++) {
    const model=fixture([async()=>null,async()=>null,async()=>null]);
    const prefix=texts.slice(0,n);
    const scores=batch=>batch.map(text=>text.charCodeAt(0));
    model.network=async inputs=>({logits:{data:scores(inputs.input_ids.data)}});
    assert.deepEqual(await scoreBatches(model,"q",prefix,true),scores(prefix));
    assert.deepEqual(model.batches.flat(),prefix.slice().sort((a,b)=>b.length-a.length));
  }
});

test("q8 sessions bound idle spinning without resizing thread pools or changing fp32",async()=>{
  const {inferenceOptions}=await import("../scripts/lib/inference-options.mjs");
  for (const threads of [1,2,6]) {
    const options={intraOpNumThreads:threads,interOpNumThreads:1};
    assert.deepEqual(inferenceOptions("fp32",threads),options);
    assert.deepEqual(inferenceOptions("q8",threads),threads===1 ? options : {
      ...options,extra:{session:{intra_op:{spin_duration_us:"100"}}},
    });
  }
});

test("two workers start long batches while the main session finishes both shorter ones",async()=>{
  const texts=Array.from({length:20},(_,i)=>String(i).padEnd([25,60,5,40][Math.floor(i/5)],"x"));
  const values=batch=>batch.map(t=>parseInt(t,10));
  const pending=[],started=[],local=[];
  const worker=inputs=>{
    const batch=inputs.input_ids.data;
    started.push(values(batch));
    return new Promise(resolve=>pending.push(()=>resolve(values(batch))));
  };
  const model=fixture([worker,worker]);
  model.network=async inputs=>{
    const data=values(inputs.input_ids.data);
    local.push(data);
    return {logits:{data}};
  };
  const scored=scoreBatches(model,"q",texts);
  await new Promise(resolve=>setImmediate(resolve));
  const completed=local.length;
  for (const finish of pending.reverse()) finish();
  assert.deepEqual(await scored,values(texts));
  assert.equal(completed,2);
  assert.deepEqual(started,[[5,6,7,8,9],[15,16,17,18,19]]);
  assert.deepEqual(local,[[0,1,2,3,4],[10,11,12,13,14]]);
  assert.deepEqual(model.disposed.sort(),texts.slice().sort());
});

test("a bad local batch cannot shift later scores and waits for other workers to finish",async()=>{
  const texts=Array.from({length:20},(_,i)=>String(i));
  let finished=0;
  const worker=async inputs=>{
    await new Promise(resolve=>setImmediate(resolve));
    finished++;
    return inputs.input_ids.data.map(Number);
  };
  const model=fixture([worker,worker]);
  let calls=0;
  model.network=async()=>({logits:{data:Array(++calls===1?4:6).fill(1)}});
  await assert.rejects(scoreBatches(model,"q",texts),/Invalid ranking scores/);
  assert.equal(finished,2);
  assert.equal(calls,1);
  assert.equal(model.disposed.length,15);
});

test("context views share idle lanes without mixing padded batches or scores",async()=>{
  const views=[10,10,7].map((n,j)=>Array.from({length:n},(_,i)=>"x".repeat(1+i+j*12)));
  const reference=fixture([]);
  reference.network=async inputs=>({logits:{data:inputs.input_ids.data.map(t=>t.length)}});
  const expected=[];
  for (const texts of views) expected.push(await scoreBatches(reference,"q",texts,true));
  for (let n=0;n<=3;n++) {
    const workers=Array.from({length:n},()=>async inputs=>inputs.input_ids.data.map(t=>t.length));
    const model=fixture(workers);
    model.network=reference.network;
    assert.deepEqual(await scoreViews(model,"q",views),expected);
    assert.deepEqual(model.batches.sort(),[...reference.batches].sort());
    assert.deepEqual(model.disposed.sort(),views.flat().sort());
  }
});

test("group scoring joins pending and cached views and retries a failed group",async()=>{
  const calls=[];
  const score=cachedScorer(async()=>[1],32,async(q,views)=>{
    calls.push(views);
    if (calls.length===1) throw Error("busy");
    return views.map(([text])=>[text.length]);
  });
  const a=["a"],b=["bb"],c=["ccc"];
  await score("q",a);
  await assert.rejects(score.views("q",[b,c]),/busy/);
  const both=score.views("q",[a,b,c,b]);
  assert.deepEqual(await score("q",b),[2]);
  assert.deepEqual(await both,[[1],[2],[3],[2]]);
  assert.deepEqual(await score.views("q",[c,a]),[[3],[1]]);
  assert.deepEqual(calls,[[b,c],[b,c]]);
});

test("a failed view waits for active workers and never starts the remaining batches",async()=>{
  let done=0;
  const worker=async inputs=>{
    await new Promise(resolve=>setImmediate(resolve));
    done++;
    return inputs.input_ids.data.map(Number);
  };
  const model=fixture([worker,worker]);
  model.network=async()=>{throw Error("unavailable");};
  const texts=Array.from({length:10},(_,i)=>String(i));
  await assert.rejects(scoreViews(model,"q",[texts,texts]),/unavailable/);
  assert.equal(done,2);
  assert.equal(model.batches.length,3);
  assert.deepEqual(model.disposed.sort(),model.batches.flat().sort());
});

test("two workers can start a second view while the first is still scoring",async()=>{
  const pending=[];
  const worker=inputs=>new Promise(resolve=>pending.push(()=>resolve(inputs.input_ids.data.map(Number))));
  const model=fixture([worker,worker]);
  model.network=async inputs=>({logits:{data:inputs.input_ids.data.map(Number)}});
  const views=[Array(10).fill("100"),Array(10).fill("2")];
  const result=scoreViews(model,"q",views);
  await new Promise(resolve=>setImmediate(resolve));
  const started=model.batches.some(batch=>batch.includes("2"));
  for (const resolve of pending) resolve();
  assert.deepEqual(await result,views.map(texts=>texts.map(Number)));
  assert.equal(started,true);
});

test("only unconditional context views are grouped, including a short final view",async()=>{
  const {contextPage}=await import("../scripts/lib/archive-rerank.mjs");
  const rows=Array.from({length:13},(_,i)=>({
    quote:String(i),preceding:["a","b"],following:["c","d"],blend_score:i===0?1:0,
  }));
  const batches=[];
  const separate=async (_,texts)=>texts.map((text,i)=>text.length+i);
  const grouped=Object.assign(async(q,texts)=>separate(q,texts),{
    async views(q,views) {
      batches.push(views.map(texts=>texts.length));
      return Promise.all(views.map(texts=>separate(q,texts)));
    },
  });
  for (const opts of [{firstOnly:true,deep:true,extended:true},{extended:true},{deep:true},{deep:true,extended:true}]) {
    assert.deepEqual(await contextPage(rows,"q",grouped,opts),await contextPage(rows,"q",separate,opts));
  }
  assert.deepEqual(batches,[[10,10],[10,3],[10,10,3]]);
});
