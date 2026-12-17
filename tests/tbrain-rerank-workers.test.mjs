import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { scoreBatches } from "../scripts/lib/archive-rerank.mjs";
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
