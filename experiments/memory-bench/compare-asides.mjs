import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { compareMessagePairs, selectMessages } from "./compare-count-messages.mjs";
import { comparePreferences } from "./compare-preferences.mjs";
import { interval } from "./compare-indexing.mjs";
import { load } from "./score.mjs";

// Only duplicate citations can yield a slot. A promoted opening has to
// add a distinct conversation that was absent from the original five.
export function selectAsides(before,slots) {
  const next=selectMessages(before,slots);
  const represented=new Set();
  const chosen=new Set(next.slice(0,5));
  for (const pair of before.slice(0,5)) {
    if (!represented.has(pair[0])) assert.ok(chosen.has(pair),"Lost first citation for a conversation");
    represented.add(pair[0]);
  }
  for (const slot of slots) {
    if (slot<5) continue;
    const [session,turn]=before[slot];
    assert.equal(turn,0);
    assert.ok(!represented.has(session),"Expected a new conversation");
    represented.add(session);
  }
  return next;
}

// Offline diagnosis only. Ask how far we would have to relax the
// protected prefix or expand the pool to fit all labels in five slots.
export function firstFeasiblePlan({supporting,citations}) {
  if (supporting.length>5) return "tooMany";
  const required=supporting.map(String);
  const ranked=citations.map(String);
  const within=k=>required.every(key=>ranked.slice(0,k).includes(key));
  const fits=keep=>new Set([...ranked.slice(0,keep),...required]).size<=5;
  if (within(5)) return "complete";
  if (!within(50)) return "missing";
  if (!within(40)) return "beyondForty";
  if (fits(3)) return "keepThree";
  if (fits(1)) return "keepOne";
  return "replaceFirst";
}

export function compareAsides(changes,...replays) {
  assert.ok(!replays.length || replays.length===4,"Supply all four replays");
  assert.ok(changes.every(r=>r.cap===5 || r.cap===12));
  return comparePreferences(load("preferences")).map(({cap,rankings:controls},i)=>{
    const result=compareMessagePairs(controls,cap,changes.filter(r=>r.cap===cap),replays[2*i],replays[2*i+1],{
      select:selectAsides,depths:[3,4,5,6,7,8,9,10,20,50],
    });
    const details=[],plans=[];
    for (const [index,rows] of result.rankings) {
      const counts={index,complete:0,keepThree:0,keepOne:0,replaceFirst:0,beyondForty:0,missing:0,tooMany:0};
      let added=0,gained=0,lost=0,reads=0;
      for (const [id,{citations,supporting}] of rows) {
        counts[firstFeasiblePlan({supporting,citations})]++;
        reads+=citations.length;
        const before=new Set(controls.get(index).get(id).citations.slice(0,5).map(String));
        const after=new Set(citations.slice(0,5).map(String));
        for (const key of after) if (!before.has(key)) added++;
        for (const key of supporting.map(String)) {
          if (!before.has(key) && after.has(key)) gained++;
          if (before.has(key) && !after.has(key)) lost++;
        }
      }
      plans.push(counts);
      details.push({index,reads,added,gained,lost});
    }
    return {cap,details,plans,...result};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  const results=compareAsides(load("asides"),...files.map(path=>
    readFileSync(path,"utf8").trim().split("\n").map(JSON.parse)));
  for (const {cap,coverage,details,plans,scores} of results) {
    console.table(plans);
    console.table(coverage.map((r,i)=>({cap,...r,...details[i]})));
    console.table(scores.filter(r=>r.k===5 || r.group==="overall")
      .map(r=>r.k===5 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
  }
}
