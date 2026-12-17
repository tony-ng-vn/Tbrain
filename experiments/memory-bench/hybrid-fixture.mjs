// Fixed indexing budgets. Only speaker, order and content drive selection.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { embedDocuments, WEIGHTS_DTYPE, EMBED_CHAR_CAP } from "../../scripts/lib/embeddings.mjs";

// Quantized inference can depend on the other members of a batch. Finish
// both original opening-message splits before embedding any later turns.
export function* documentBatches(cases,allUsers) {
  const seen = new Set();
  for (const expand of allUsers ? [false,true] : [false]) {
    for (const dev of [true,false]) {
      const input = [];
      for (const row of cases) {
        if ((createHash("sha256").update(row.question_id).digest()[0]<128)!==dev) continue;
        for (const turns of row.haystack_sessions) {
          for (const {role,content} of turns) {
            if (role!=="user" || !content.trim()) continue;
            const text = content.slice(0,256);
            if (!seen.has(text)) {
              seen.add(text);
              input.push(text);
            }
            if (!expand) break;
          }
        }
      }
      input.sort((a,b)=>a.length-b.length);
      for (let i=0; i<input.length; i+=8) yield input.slice(i,i+8);
    }
  }
}

export async function prepare(cases,allUsers=false) {
  assert.equal(WEIGHTS_DTYPE,"q8");
  assert.equal(EMBED_CHAR_CAP,2048);
  const vectors = new Map();
  for (const batch of documentBatches(cases,allUsers)) {
    const output = await embedDocuments(batch);
    batch.forEach((s,j)=>vectors.set(s,Float32Array.from(output[j])));
  }
  return text => {
    const vector = vectors.get(text.slice(0,256));
    assert.ok(vector);
    return JSON.stringify(Array.from(vector));
  };
}
