import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";

function median(values) {
  const sorted=values.toSorted((a,b)=>a-b);
  return (sorted[59]+sorted[60])/2;
}

export function vectorSummary(forward=load("vector-wire"),reverse=load("vector-wire-reversed")) {
  const control=load("brief-rerank-probes");
  assert.equal(control.length,120);
  return [forward,reverse].map((rows,run)=>{
    assert.equal(rows.length,control.length);
    for (const [i,{q,ids,bytes,ms,first}] of rows.entries()) {
      assert.equal(first,(i+run)%2);
      assert.equal(q,control[i].q);
      assert.deepEqual(ids,control[i].passages.ids);
      assert.ok(Number.isInteger(bytes[0]) && bytes[0]>0);
      assert.deepEqual(bytes,[forward[i].bytes[0],4+768*4]);
      assert.equal(ms.length,2);
      for (const pair of ms) assert.ok(pair.length===2 && pair.every(n=>Number.isFinite(n) && n>0));
    }
    const result={textBytes:median(rows.map(r=>r.bytes[0])),binaryBytes:rows[0].bytes[1]};
    for (const [pass,name] of ["rank","reuse"].entries()) {
      const pairs=rows.map(r=>r.ms[pass]);
      for (const [j,format] of ["Text","Binary"].entries()) {
        const values=pairs.map(p=>p[j]).sort((a,b)=>a-b);
        result[name+format]=[median(values),values[113]].map(v=>+v.toFixed(3));
      }
      result[name+"Faster"]=pairs.filter(([a,b])=>b<a).length;
    }
    return result;
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===2);
  console.table(vectorSummary(...files.map(f=>readFileSync(f,"utf8").trim().split("\n").map(JSON.parse))));
}
