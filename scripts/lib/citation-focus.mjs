import { stem, STOPWORDS, tokenize } from "./retrieval/text.mjs";

function terms(text) {
  return new Set(tokenize(text).terms.filter(t=>!STOPWORDS.has(t)).map(stem));
}

const question=/[?\uFF1F]/;
const firstPerson=/\b(i|my|me|we|our|us)\b/i;

// Score only already visible excerpts. A reply can carry the answer even
// when the original question contains most of the matching words.
function scoreNeighbors(words,anchor,{before,after}) {
  const neighbors=[...before,...after];
  return neighbors.map((message,i)=>{
    const position=i-before.length+Number(i>=before.length);
    const previous=position===1 ? anchor : neighbors[i-1]?.text;
    const name=stem(message.speaker);
    let matches=0;
    for (const word of terms(message.text)) {
      if (word!==name && words.has(word)) matches++;
    }
    const score=Number(words.has(name))-Math.log(Math.abs(position))+
      0.5*(matches+Number(firstPerson.test(message.text))+
        Number(question.test(previous??""))-Number(question.test(message.text)));
    return {position,score,message};
  });
}

function compare(a,b) {
  return b.score-a.score || (a.rank??0)-(b.rank??0) || Math.abs(a.position)-Math.abs(b.position) || a.position-b.position;
}

function selected(items,total) {
  const result={before:[],after:[],omitted_neighbors:total-items.length};
  for (const {message,position} of items.sort((a,b)=>a.position-b.position)) {
    result[position<0?"before":"after"].push({...message,relative_position:position});
  }
  return result;
}

export function focusNeighbors(query,anchor,window,limit) {
  const scored=scoreNeighbors(terms(query),anchor,window);
  return selected(scored.sort(compare).slice(0,limit),scored.length);
}

// Spend a shared allowance only on unique context. A match one rank
// later needs one extra word or reply signal to tie the earlier hit.
export function focusPage(query,hits,limit,remaining) {
  const words=terms(query);
  const seen=new Set(hits.map(hit=>hit.id));
  const choices=hits.map(()=>[]);
  const candidates=hits.flatMap((hit,rank)=>
    scoreNeighbors(words,hit.text.slice(0,512),hit).map(item=>({...item,rank,score:item.score-rank/2})));
  candidates.sort(compare);
  for (const item of candidates) {
    if (!remaining) break;
    const group=choices[item.rank];
    if (group.length===limit || seen.has(item.message.id)) continue;
    group.push(item);
    seen.add(item.message.id);
    remaining--;
  }
  for (const [i,hit] of hits.entries()) {
    Object.assign(hit,selected(choices[i],hit.before.length+hit.after.length));
  }
}

// Ranked hits own their slots. Spend the page allowance on the nearest
// non-repeating neighbors of each hit, preserving original positions.
export function limitContext(hits, remaining) {
  const seen=new Set(hits.map(h=>h.id));
  for (const hit of hits) {
    const {before,after}=hit;
    hit.before=[];
    hit.after=[];
    const take=(message,position)=>{
      if (!remaining || !message || seen.has(message.id)) return;
      seen.add(message.id);
      remaining--;
      const item={...message,relative_position:position};
      if (position<0) hit.before.unshift(item);
      else hit.after.push(item);
    };
    for (let i=0;remaining && i<Math.max(before.length,after.length);i++) {
      take(before.at(-1-i),-1-i);
      take(after[i],i+1);
    }
    hit.omitted_neighbors=before.length+after.length-hit.before.length-hit.after.length;
  }
}
