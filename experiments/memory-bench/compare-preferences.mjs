import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { compareMessagePairs, promoteMessages } from "./compare-count-messages.mjs";
import { compareDurations } from "./compare-durations.mjs";
import { interval } from "./compare-indexing.mjs";
import { load } from "./score.mjs";

function coversSessions({supporting,citations}) {
  const seen=new Set(citations.slice(0,5).map(([s])=>s));
  return supporting.every(([s])=>seen.has(s));
}

export function comparePreferences(changes,...replays) {
  assert.ok(!replays.length || replays.length===4,"Supply all four replays");
  assert.ok(changes.every(r=>r.cap===5 || r.cap===12));
  return compareDurations(load("durations")).map(({cap,rankings:controls},i)=>{
    const updates=changes.filter(r=>r.cap===cap);
    const result=compareMessagePairs(controls,cap,updates,replays[2*i],replays[2*i+1],{
      select:(before,slots)=>promoteMessages(before,slots,40),depths:[3,4,5,10,20,40,50],
    });
    const promotions=result.coverage.map(({index})=>{
      const originalRanks=updates.filter(r=>r.index===index).flatMap(r=>r.slots)
        .filter(slot=>slot>=5).map(slot=>slot+1).sort((a,b)=>a-b);
      let sessionGains=0,sessionLosses=0,reads=0;
      for (const [id,row] of result.rankings.get(index)) {
        reads+=row.citations.length;
        const delta=Number(coversSessions(row))-Number(coversSessions(controls.get(index).get(id)));
        if (delta>0) sessionGains++;
        if (delta<0) sessionLosses++;
      }
      return {index,reads,sessionGains,sessionLosses,beyondTen:originalRanks.filter(n=>n>10).length,
        beyondTwenty:originalRanks.filter(n=>n>20).length,originalRanks};
    });
    return {cap,promotions,...result};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  const results=comparePreferences(load("preferences"),...files.map(path=>
    readFileSync(path,"utf8").trim().split("\n").map(JSON.parse)));
  for (const {cap,coverage,promotions,scores} of results) {
    console.table(coverage.map(r=>({cap,...r})));
    console.table(promotions.map(r=>({...r,originalRanks:r.originalRanks.join(",")})));
    console.table(scores.filter(r=>r.k===5 || r.group==="overall")
      .map(r=>r.k===5 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
  }
}
