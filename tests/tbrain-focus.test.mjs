import test from "node:test";
import assert from "node:assert/strict";
import { focusNeighbors, focusPage } from "../scripts/lib/citation-focus.mjs";

test("a named speaker's reply can outrank an adjacent question without rewriting messages",()=>{
  const before=[{text:"I am here.",speaker:"Bob"}];
  const after=[{text:"Which trail?",speaker:"Bob"},{text:"I took the cedar trail.",speaker:"Alice"}];
  const original=structuredClone({before,after});
  const small=focusNeighbors("Which trail did Alice take?","Hello",{before,after},1);
  assert.deepEqual(small,{before:[],after:[{...after[1],relative_position:2}],omitted_neighbors:2});
  const full=focusNeighbors("Which trail did Alice take?","Hello",{before,after},3);
  assert.deepEqual(full.before.map(v=>v.relative_position),[-1]);
  assert.deepEqual(full.after.map(v=>v.relative_position),[1,2]);
  assert.deepEqual({before,after},original);
});

test("a reply to the citation gets credit for its question and ties stay in source order",()=>{
  const v={text:"Friday.",speaker:null};
  const neighbors={before:[v,v],after:[v,v]};
  assert.deepEqual(focusNeighbors("When?","Anyone here?",neighbors,1).after,[{...v,relative_position:1}]);
  assert.deepEqual(focusNeighbors("When?","Welcome",neighbors,1).before,[{...v,relative_position:-1}]);
  assert.deepEqual(focusNeighbors("When?","Welcome",{before:[],after:[]},1),{before:[],after:[],omitted_neighbors:0});
});

test("shared focus can spend the last slot on a later hit and breaks ties by rank",()=>{
  const hit=(id,text,reply,speaker)=>({id,text,before:[],after:[{id:id+"1",text:reply,speaker}]});
  const hits=[hit("a","Noise","Unrelated?","Bob"),hit("b","Which trail?","I took the cedar trail.","Alice")];
  focusPage("Which trail did Alice take?",hits,1,1);
  assert.equal(hits[0].omitted_neighbors,1);
  assert.equal(hits[1].after[0].id,"b1");
  const tied=[hit("a","Noise","Friday.","Bob"),hit("b","When?","Friday.","Bob")];
  focusPage("When?",tied,1,1);
  assert.equal(tied[0].after[0].id,"a1");
  assert.equal(tied[1].omitted_neighbors,1);
});
