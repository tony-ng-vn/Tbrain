// Verify the two published result files without storing questions, answers
// or retrieved text. Their native labels and our strict labels differ.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { load } from "./score.mjs";
import { palaceCounts } from "./palace-counts.mjs";

function read(file,hash) {
  const bytes=readFileSync(file);
  assert.equal(createHash("sha256").update(bytes).digest("hex"),hash);
  return JSON.parse(bytes);
}

const [input,hybrid,raw]=process.argv.slice(2);
assert.ok(input && hybrid && raw,"Supply locomo10.json, hybrid and raw result files");
const histories=read(input,"79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4");
const files=[
  read(hybrid,"f7f11bad92cf7406a6e93aa776524bf97d0bc84032786e62585835a4582a1dcf"),
  read(raw,"b8bc53a7a0595786fdff470dedd28dc6819d414619acd432748f443c6c907041"),
];
const counts=[];
for (const [index,{sample_id,qa}] of histories.entries()) {
  for (const [q,{question,evidence}] of qa.entries()) {
    const ids=fn=>new Set(evidence.map(fn).filter(Boolean).map(m=>"session_"+m[1]));
    const native=ids(x=>/^D(\d+):/.exec(x));
    const strict=ids(x=>/^D(\d+):\d+$/.exec(x.trim()));
    const result=[index,q,native.size,strict.size];
    for (const file of files) {
      const row=file[counts.length];
      assert.deepEqual([row.sample_id,row.question,row.evidence],[sample_id,question,evidence]);
      const found=new Set(row.retrieved_ids);
      assert.equal(found.size,10);
      const hits=set=>[...set].filter(id=>found.has(id)).length;
      assert.equal(row.recall,native.size?hits(native)/native.size:1);
      result.push(hits(native),hits(strict));
    }
    counts.push(result);
  }
}
assert.ok(files.every(file=>file.length===counts.length));
assert.deepEqual(counts,load("mempalace-support"));
console.log(JSON.stringify({native:counts.length,strict:palaceCounts(counts).length}));
