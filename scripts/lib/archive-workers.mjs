// The parent owns the tokenizer and the pinned model download. Each optional
// worker handles at most one fixed batch at a time, with no queue of excerpts.
import { inferenceOptions } from "./inference-options.mjs";
import { Worker, parentPort, workerData } from "node:worker_threads";

export function workerCount(value) {
  return /^[123]$/.test(value) ? Number(value) : 0;
}

export function batchWorker(start) {
  let thread, pending, stopped=false;
  function finish(scores) {
    const resolve=pending;
    pending=undefined;
    thread?.unref();
    resolve?.(scores);
  }
  function stop() {
    stopped=true;
    finish(null);
  }
  const score=inputs=>{
    if (stopped || pending) return null;
    return new Promise(resolve=>{
      pending=resolve;
      try {
        if (!thread) {
          thread=start();
          thread.on("message",finish);
          thread.on("error",stop);
          thread.on("exit",stop);
        }
        thread.ref();
        thread.postMessage(Object.fromEntries(Object.entries(inputs).map(([name,{dims,data}])=>[name,{dims,data}])));
      } catch {
        thread?.terminate();
        stop();
      }
    });
  };
  score.close=()=>{
    if (!stopped) {
      try { thread?.postMessage(null); } catch { thread?.terminate(); }
    }
    stop();
  };
  return score;
}

export function createWorkers(count,path) {
  return Array.from({length:count},()=>batchWorker(()=>new Worker(new URL(import.meta.url),{
    env:{},execArgv:[],workerData:{archiveModel:path},
  })));
}

if (workerData?.archiveModel && parentPort) {
  const {InferenceSession,Tensor}=await import("onnxruntime-node");
  const network=await InferenceSession.create(workerData.archiveModel,inferenceOptions("q8",2));
  parentPort.on("message",async batch=>{
    if (!batch) {
      await network.release();
      parentPort.close();
      return;
    }
    const inputs={};
    let output;
    try {
      for (const name of network.inputNames) {
        const {dims,data}=batch[name];
        inputs[name]=new Tensor("int64",data,dims);
      }
      output=await network.run(inputs);
      parentPort.postMessage(Array.from(output.logits.data));
    } catch {
      // Let the parent retry this exact batch on the local session.
      parentPort.postMessage(null);
    } finally {
      for (const tensor of [...Object.values(inputs),...Object.values(output ?? {})]) tensor.dispose();
    }
  });
}
