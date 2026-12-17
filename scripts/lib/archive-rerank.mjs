// Opt-in local scoring for a bounded prefix of hybrid search. The model only
// sees eligible excerpts. Never retain input text or tensors across requests.
import { homedir } from "node:os";
import { join } from "node:path";

export const RERANK_DEPTH = 20;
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

export async function scoreLocalPassages(query,texts) {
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

export async function rerankArchive(rows,query,intent,scorePassages=scoreLocalPassages) {
  if (rows.length<3) return rows;
  const head = rows.slice(0,RERANK_DEPTH);
  const logits = await scorePassages(query,head.map(r=>r.quote.slice(0,700)));
  if (logits.length!==head.length || !logits.every(Number.isFinite)) throw new Error("Invalid ranking scores");
  // Keep the original first hit. Blend question/passage relevance with the
  // original reciprocal rank and a preference for the requested speaker.
  const ranked = head.map((row,i)=>{
    const preferred = intent==="assistant" ? row.speaker==="assistant"
      : intent==="personal" && (row.speaker==="tony" || row.speaker==="user");
    return {row,score:i===0 ? Infinity : logits[i]/4 - Math.log(i+1) + (preferred ? 2 : 0)};
  });
  ranked.sort((a,b)=>b.score-a.score);
  return [...ranked.map(entry=>entry.row),...rows.slice(RERANK_DEPTH)];
}
