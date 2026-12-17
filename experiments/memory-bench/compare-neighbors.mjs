// Pair each cap with its own control so extra slots cannot inflate the gain.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load, metrics } from "./score.mjs";
import { compareMultiple } from "./compare-multiple.mjs";

export function compareNeighbors(after,cap) {
  // Both runs must match the frozen labels, session ordering, primary
  // citations and per-episode limit. Check every result, including the tail.
  const before = load(cap===3 ? "multiple" : "multiple-5");
  compareMultiple(before,cap);
  compareMultiple(after,cap);
  const history = new Map(load("hybrid").map(r=>[r.id,r.split]));
  const original = new Map(before.map(r=>[r.id,r.citations]));
  const ids = pairs=>pairs.map(p=>p.join("/"));
  const paired = after.map(({id,supporting,citations})=>{
    const prev = ids(original.get(id));
    const next = ids(citations);
    const score = (list,k)=>metrics(ids(supporting),list,k).all;
    return {split:history.get(id),readbacks:next.length,
      changed5:prev.slice(0,5).join()!==next.slice(0,5).join(),
      before5:score(prev,5),after5:score(next,5),
      before10:score(prev,10),after10:score(next,10),
      before50:score(prev,50),after50:score(next,50)};
  });
  return ["overall","dev","reserved"].map(group=>{
    const part = paired.filter(r=>group==="overall" || group===r.split);
    const totals = {cap,group,n:part.length};
    for (const key of ["before5","after5","changed5","before10","after10","before50","after50","readbacks"]) {
      totals[key] = part.reduce((n,r)=>n+Number(r[key]),0);
    }
    return {...totals,gains:part.filter(r=>r.after50>r.before50).length,
      losses:part.filter(r=>r.after50<r.before50).length};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const read = (path,name)=>path
    ? readFileSync(path,"utf8").trim().split("\n").map(line=>JSON.parse(line))
    : load(name);
  console.table([
    ...compareNeighbors(read(process.argv[2],"neighbors-3"),3),
    ...compareNeighbors(read(process.argv[3],"neighbors-5"),5),
  ]);
}
