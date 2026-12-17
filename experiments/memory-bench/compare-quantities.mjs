import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { compareAsides } from "./compare-asides.mjs";
import { compareMessagePairs } from "./compare-count-messages.mjs";
import { interval } from "./compare-indexing.mjs";
import { load } from "./score.mjs";

export function swapQuantities(before,{kind,swaps}) {
  assert.ok(kind==="age" || kind==="amount");
  assert.ok(Array.isArray(swaps) && swaps.length>0);
  const next=before.slice(),used=new Set();
  let previous=0;
  for (const pair of swaps) {
    assert.ok(Array.isArray(pair) && pair.length===2 && pair.every(Number.isSafeInteger));
    const [early,late]=pair;
    assert.ok(early>previous && early<5 && late>=5 && late<Math.min(50,before.length));
    previous=early;
    const session=before[late][0];
    assert.ok(!used.has(session),"Repeated conversation");
    used.add(session);
    if (kind==="age") assert.ok(early>=3);
    else {
      assert.equal(before[early][0],session);
      assert.notEqual(before[early][1],0,"Displaced opening");
    }
    next[early]=before[late];
    next[late]=before[early];
  }
  return next;
}

// The last required citation determines the first complete cutoff.
// An absent citation never counts, even at the end of a short list.
function completeAt(row) {
  const keys=row.citations.map(String);
  return Math.max(...row.supporting.map(pair=>{
    const i=keys.indexOf(String(pair));
    return i<0 ? Infinity : i+1;
  }));
}

export function compareQuantities(changes,...replays) {
  assert.ok(!replays.length || replays.length===4,"Supply all four replays");
  assert.ok(changes.every(r=>r.cap===5 || r.cap===12));
  return compareAsides(load("asides")).map(({cap,rankings:controls},i)=>{
    const updates=changes.filter(r=>r.cap===cap);
    const result=compareMessagePairs(controls,cap,updates.map(r=>({...r,slots:r})),
      replays[2*i],replays[2*i+1],{select:swapQuantities,depths:[1,3,5,10,20,40,50]});
    const details=[];
    for (const [index,rows] of result.rankings) {
      for (const kind of ["age","amount"]) {
        const group=updates.filter(r=>r.index===index && r.kind===kind);
        const counts={index,kind,changed:group.length,swaps:0,beyondForty:0,gains:0,losses:0,
          supportingIn:0,supportingOut:0,worseCutoffs:0};
        for (const {id,swaps} of group) {
          const before=controls.get(index).get(id),after=rows.get(id);
          const oldRank=completeAt(before),newRank=completeAt(after);
          counts.gains+=Number(newRank<=5 && oldRank>5);
          counts.losses+=Number(oldRank<=5 && newRank>5);
          if (newRank>oldRank) counts.worseCutoffs+=newRank-oldRank;
          const labels=new Set(before.supporting.map(String));
          for (const [early,late] of swaps) {
            counts.swaps++;
            counts.beyondForty+=Number(late>=40);
            counts.supportingIn+=Number(labels.has(String(before.citations[late])));
            counts.supportingOut+=Number(labels.has(String(before.citations[early])));
          }
        }
        details.push(counts);
      }
    }
    return {cap,details,...result};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  const results=compareQuantities(load("quantities"),...files.map(path=>
    readFileSync(path,"utf8").trim().split("\n").map(JSON.parse)));
  for (const {cap,details,coverage,scores} of results) {
    console.table(coverage.map(r=>({cap,...r})));
    console.table(details);
    console.table(scores.filter(r=>r.k===5 || r.group==="overall")
      .map(r=>r.k===5 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
  }
}
