import assert from "node:assert/strict";
import test from "node:test";
import { outputMetadata } from "../scripts/lib/operation-metadata.mjs";

test("storage status traces contain only bounded counts",()=>{
  const result=outputMetadata({text_search_available:true,evidence:{total:4,quote:"PRIVATE"},nodes:null});
  assert.deepEqual(result.indexing,{available:true,evidence:{total:4},nodes:null});
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
});
