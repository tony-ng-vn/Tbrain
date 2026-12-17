// Opt-in local scoring for a bounded prefix of hybrid search. The model only
// sees eligible excerpts. Never retain input text or tensors across requests.
import { createHash } from "node:crypto";
import { LruCache } from "./embeddings.mjs";
import { homedir } from "node:os";
import { join } from "node:path";

export const RERANK_DEPTH = 20;
const PRESERVE = 10;
const EXTENDED_DEPTH = 40;
const pastEvent = /\b(i (just|recently|already|actually|had|got|went|was|bought|took|started|have|\w+ed)|ago|last|recently|yesterday|today)\b/i;

// Pages contained in the first ten need only the original model candidates.
export function candidateDepth(intent,offset,limit) {
  return intent==="personal" && offset+limit>PRESERVE ? EXTENDED_DEPTH : RERANK_DEPTH;
}
const model = "Xenova/ms-marco-MiniLM-L-6-v2";
const revision = "a09144355adeed5f58c8ed011d209bf8ee5a1fec";
let runtime, idle, active = 0;

async function load() {
  const { AutoTokenizer, AutoModelForSequenceClassification } = await import("@huggingface/transformers");
  const options = { revision, cache_dir:join(homedir(),".fuzzy-brain","models") };
  const tokenizer = await AutoTokenizer.from_pretrained(model,options);
  const network = await AutoModelForSequenceClassification.from_pretrained(model,{
    ...options,dtype:"q8",session_options:{intraOpNumThreads:2,interOpNumThreads:1},
  });
  return {tokenizer,network};
}

async function scoreLocalPassages(query,texts) {
  clearTimeout(idle);
  active++;
  try {
    runtime ??= load().catch(error=>{ runtime=undefined; throw error; });
    const {tokenizer,network} = await runtime;
    const scores = [];
    // Fixed batches also keep quantization independent of page boundaries.
    for (let i=0;i<texts.length;i+=5) {
      const batch = texts.slice(i,i+5);
      const inputs = tokenizer(batch.map(()=>query),{
        text_pair:batch,padding:true,truncation:true,max_length:192,
      });
      let output;
      try {
        output = await network(inputs);
        scores.push(...output.logits.data);
      } finally {
        for (const tensor of [...Object.values(inputs),...Object.values(output ?? {})]) tensor.dispose?.();
      }
    }
    return scores;
  } finally {
    if (--active===0 && runtime) {
      idle = setTimeout(()=>{
        const previous = runtime;
        runtime = undefined;
        previous.then(({network})=>network.dispose()).catch(()=>{});
      },300_000);
      idle.unref();
    }
  }
}

function checkScores(logits,length) {
  if (logits.length!==length || !logits.every(Number.isFinite)) throw new Error("Invalid ranking scores");
}

// Permission checks and attribution run even on a cache hit. Only digests
// and numeric scores survive, never query strings or evidence excerpts.
export function cachedScorer(score,capacity=32) {
  const cache = new LruCache(capacity);
  return async (query,texts)=>{
    const key = createHash("sha256").update(JSON.stringify([query,texts])).digest("hex");
    const saved = cache.get(key);
    if (saved) return saved;
    const logits = await score(query,texts);
    checkScores(logits,texts.length);
    cache.set(key,logits);
    return logits;
  };
}

const local = cachedScorer(scoreLocalPassages);

// Counts and timelines often need several indirect mentions of one event.
// Explicit questions about a previous reply keep the advice ranking.
export function eventQuestion(query,intent) {
  return intent!=="assistant" && intent!=="discussion" && /\b(how many|total|first|last|when|before|after|order|ago|earlier|later|since)\b/i.test(query);
}

export async function rerankArchive(rows,query,intent,scorePassages=local) {
  if (rows.length<3) return rows;
  const head = rows.slice(0,RERANK_DEPTH);
  const logits = await scorePassages(query,head.map(r=>r.quote.slice(0,700)));
  checkScores(logits,head.length);
  // Keep the original first hit. Blend question/passage relevance with the
  // original reciprocal rank and a preference for the requested speaker.
  const events = eventQuestion(query,intent);
  const ranked = head.map((row,i)=>{
    if (i===0) return {row,score:Infinity};
    const user = row.speaker==="tony" || row.speaker==="user";
    const preferred = intent==="assistant" ? row.speaker==="assistant" : intent==="personal" && user;
    let score = logits[i]/4 - Math.log(i+1) + (preferred ? 2 : 0);
    if (events) {
      // Reward similarity above the hybrid cutoff. Missing and zero vectors
      // have no usable distance and must never receive a perfect score.
      if (Number.isFinite(row.distance)) score += 12*Math.max(0,0.55-row.distance);
      if (user && pastEvent.test(row.quote.slice(0,700))) score += 0.75;
    }
    return {row,score};
  });
  ranked.sort((a,b)=>b.score-a.score);
  const ordered = [...ranked.map(entry=>entry.row),...rows.slice(RERANK_DEPTH)];
  if (intent!=="personal" || ordered.length<=PRESERVE) return ordered;
  // Leave the first ten unchanged. Reorder only positions 11-40, so a
  // promising later personal account can surface without more model calls
  // on the initial page. Scores and rank positions use the same log scale.
  const tail = ordered.slice(PRESERVE,EXTENDED_DEPTH).map((row,i)=>{
    const user = row.speaker==="user" || row.speaker==="tony";
    const preference = !user ? 0 : pastEvent.test(row.quote.slice(0,700)) ? 1 : 0.5;
    return {row,score:preference-Math.log(PRESERVE+i+1)};
  });
  tail.sort((a,b)=>b.score-a.score);
  return [...ordered.slice(0,PRESERVE),...tail.map(entry=>entry.row),...ordered.slice(EXTENDED_DEPTH)];
}
