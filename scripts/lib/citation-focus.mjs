import { stem, STOPWORDS, tokenize } from "./retrieval/text.mjs";

function terms(text) {
  return new Set(tokenize(text).terms.filter(t=>!STOPWORDS.has(t)).map(stem));
}

const question=/[?\uFF1F]/;
const firstPerson=/\b(i|my|me|we|our|us)\b/i;

// Score only already visible excerpts. A reply can carry the answer even
// when the original question contains most of the matching words.
export function focusNeighbors(query,anchor,{before,after},limit) {
  const words=terms(query);
  const neighbors=[...before,...after];
  const scored=neighbors.map((message,i)=>{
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
  scored.sort((a,b)=>b.score-a.score || Math.abs(a.position)-Math.abs(b.position) || a.position-b.position);
  const result={before:[],after:[],omitted_neighbors:Math.max(0,scored.length-limit)};
  for (const {message,position} of scored.slice(0,limit).sort((a,b)=>a.position-b.position)) {
    result[position<0?"before":"after"].push({...message,relative_position:position});
  }
  return result;
}
