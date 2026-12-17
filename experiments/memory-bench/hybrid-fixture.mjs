// Fixed, deliberately incomplete indexing budget. No label-dependent selection.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { embedDocuments, WEIGHTS_DTYPE, EMBED_CHAR_CAP } from "../../scripts/lib/embeddings.mjs";

export async function prepare(cases) {
  assert.equal(WEIGHTS_DTYPE,"q8");
  assert.equal(EMBED_CHAR_CAP,2048);
  const vectors = new Map();
  for (const dev of [true,false]) {
    const rows = cases.filter(r=>(createHash("sha256").update(r.question_id).digest()[0]<128)===dev);
    const heads = rows.flatMap(r=>r.haystack_sessions.map(turns=>
      turns.find(t=>t.role==="user" && t.content.trim())?.content.slice(0,256)));
    const input = [...new Set(heads)].filter(s=>s&&!vectors.has(s)).sort((a,b)=>a.length-b.length);
    for (let i=0; i<input.length; i+=8) {
      const batch = input.slice(i,i+8);
      const output = await embedDocuments(batch);
      batch.forEach((s,j)=>vectors.set(s,JSON.stringify(output[j])));
    }
  }
  return text => {
    const vector = vectors.get(text.slice(0,256));
    assert.ok(vector);
    return vector;
  };
}
