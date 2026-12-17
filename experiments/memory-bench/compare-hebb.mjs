// Hebb Mind v4 calls the any-hit rate Recall@10 in its headline.
// Its confidence field tracks the fraction of distinct gold sessions.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { applyOrders } from "./compare-adjacent.mjs";
import { goals, load } from "./score.mjs";

export function compareHebb(support=load("hebb-support")) {
  const rows=applyOrders(load("locomo"),load("adjacent-locomo"));
  assert.equal(rows.length,1978);
  assert.equal(support.length,rows.length);
  const cases=rows.map(({index,q,gold,wide,order},i)=>{
    const [history,question,count]=support[i];
    assert.deepEqual([history,question],[index,q]);
    assert.ok(Number.isInteger(count) && count>=0 && count<=gold.length);
    const top=order.slice(0,10).map(j=>wide[j]);
    assert.equal(new Set(top).size,top.length);
    const found=gold.filter(id=>top.includes(id)).length;
    return {index,before:count/gold.length,after:found/gold.length};
  });
  const targets=goals().filter(g=>g.group==="LoCoMo Hebb Mind v4");
  const summary=[];
  for (const group of ["overall","first six","last four"]) {
    const part=cases.filter(r=>group==="overall" || (r.index<6)===(group==="first six"));
    for (const metric of ["hit10","recall10"]) {
      const score=x=>metric==="hit10"?Number(x>0):x;
      const mean=key=>100*part.reduce((n,r)=>n+score(r[key]),0)/part.length;
      const target=targets.find(t=>t.metric===metric);
      assert.deepEqual(target.names,["bge-large__rerank"]);
      if (group==="overall") assert.ok(Math.abs(mean("before")-target.best)<1e-8);
      const gains=part.filter(r=>score(r.after)>score(r.before)).length;
      const losses=part.filter(r=>score(r.after)<score(r.before)).length;
      summary.push({group,metric,n:part.length,hebb:+mean("before").toFixed(4),
        tbrain:+mean("after").toFixed(4),gains,losses,
        ...(group==="overall" && {target:target.goal,met:mean("after")>=target.goal})});
    }
  }
  return summary;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) console.table(compareHebb());
