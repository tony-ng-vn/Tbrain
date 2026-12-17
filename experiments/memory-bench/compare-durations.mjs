import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { compareCountMessages, compareMessagePairs } from "./compare-count-messages.mjs";
import { compareHistoryDetails } from "./compare-history-details.mjs";
import { interval } from "./compare-indexing.mjs";
import { load } from "./score.mjs";

// Offline upper bound on complete hits with perfect knowledge of the
// required messages. Never use supporting labels in the reader.
export function fitsFive({supporting,citations},depth,protect=false) {
  const available=new Set(citations.slice(0,depth).map(String));
  if (supporting.some(pair=>!available.has(String(pair)))) return false;
  if (!protect) return supporting.length<=5;

  // Keep positions 1-3 and pay a slot for every previously represented
  // conversation still absent after including all required messages.
  const required=supporting.concat(citations.slice(0,3));
  const slots=new Set(required.map(String));
  const represented=new Set(required.map(([i])=>i));
  const missing=new Set(citations.slice(0,5).map(([i])=>i).filter(i=>!represented.has(i)));
  return slots.size+missing.size<=5;
}

export function compareDurations(changes,...replays) {
  assert.ok(!replays.length || replays.length===4,"Supply all four replays");
  assert.ok(changes.every(r=>r.cap===5 || r.cap===12));
  const five=compareCountMessages(load("count-messages")).rankings;
  const deep=compareHistoryDetails(load("history-details")).rankings;
  return [five,deep].map((controls,i)=>{
    const cap=i===0?5:12;
    const result=compareMessagePairs(controls,cap,changes.filter(r=>r.cap===cap),replays[2*i],replays[2*i+1]);
    const bounds=[];
    for (const [index,rows] of result.rankings) {
      const all=[...rows.values()];
      const count=k=>all.filter(row=>fitsFive(row,k)).length;
      const protectedTen=[...controls.get(index).values()].filter(row=>fitsFive(row,10,true)).length;
      bounds.push({cap,index,reads:all.reduce((n,row)=>n+row.citations.length,0),
        complete:count(5),protectedTen,ten:count(10),twenty:count(20),
        forty:count(40),fifty:count(50),tooMany:all.filter(row=>row.supporting.length>5).length});
    }
    return {cap,bounds,...result};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  const results=compareDurations(load("durations"),...files.map(path=>
    readFileSync(path,"utf8").trim().split("\n").map(JSON.parse)));
  console.table(results.flatMap(r=>r.bounds));
  for (const {cap,coverage,scores} of results) {
    console.table(coverage.map(r=>({cap,...r})));
    console.table(scores.filter(r=>r.k===5 || r.group==="overall")
      .map(r=>r.k===5 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
  }
}
