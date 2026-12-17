# Individual messages on ConvoMem

This report describes v0.102.0.
See [updated passage ranking](../passages/passage-ranking.md) for the current results and replay commands.

Use [passages mode](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/docs/tbrain.md#ranking-individual-messages) for individual messages in well-indexed conversations.
On a sample from [Salesforce ConvoMem](https://huggingface.co/datasets/Salesforce/ConvoMem/tree/e3e9b39115b02346824c70d349350de738f8be41), Tbrain found all supporting messages in the first ten results for 378 of 387 scored questions.
The previous local reranker found 370.
The [published Markgatcha/memos rankings](https://github.com/Markgatcha/memos/blob/a2e30a68004fa5746297387bbee82e3f1966f558/docs/artifacts/convomem-525-retrieval.json) covered 340.
The published run missed 47 questions and Tbrain missed nine, reducing the observed error rate by 80.9%.
These results measure message retrieval only.
They do not establish a lead across products or measure generated answers.

## Same questions and evidence

The [comparison](https://memos.readthedocs.io/en/latest/benchmark-comparison/#convomem-retrieval-only-message-evidence) describes a retrieval run with all-minilm, a speaker header and equal fusion weights.
We rescored its published message IDs without rerunning the engine.
The report marks its checkout dirty and does not specify a model revision.
We matched all 525 rows by category, ordered relevant message IDs and membership of every returned ID in the corresponding history.
We excluded the same 138 questions with no matching evidence, including cases where annotation text does not match a message exactly.
The remaining questions have 440 relevant message positions.
Some questions in the abstention category have evidence.
Retrieving that evidence does not prove that the reader would abstain correctly.

Each row reports counts for any and all relevant messages, followed by percentages.
Recall and precision average the per-question fractions.
Micro recall divides the total hits by 440 and micro precision divides them by the number of results returned.
Precision uses the actual page length.
An empty page scores zero.
MRR uses the first relevant rank and nDCG uses binary gains with a discount of one over log base two of rank plus one.

| Limit | Reader | Any | All | Recall | Micro recall | MRR | nDCG | Precision | Micro precision |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | Reported | 316 | 297 | 79.20 | 77.05 | 64.11 | 67.00 | 17.52 | 17.52 |
| 5 | Hybrid | 361 | 347 | 91.47 | 90.45 | 75.91 | 79.10 | 20.57 | 20.57 |
| 5 | Hybrid with MiniLM | 361 | 350 | 91.86 | 91.59 | 76.96 | 80.24 | 20.83 | 20.83 |
| 5 | Passages | 371 | 362 | 94.70 | 94.32 | 84.67 | 86.39 | 21.45 | 21.45 |
| 10 | Reported | 352 | 340 | 89.41 | 88.41 | 65.36 | 70.49 | 10.08 | 10.07 |
| 10 | Hybrid | 373 | 366 | 95.48 | 95.23 | 76.34 | 80.52 | 10.90 | 10.88 |
| 10 | Hybrid with MiniLM | 374 | 370 | 96.12 | 96.14 | 77.45 | 81.73 | 11.00 | 10.98 |
| 10 | Passages | 381 | 378 | 98.06 | 97.95 | 85.02 | 87.54 | 11.15 | 11.15 |

Against the published run, passages gained 65 complete hits at five and 38 at ten without losing any.
Against the local reranker it gained 17 and lost five at five, and gained eight with no losses at ten.
It cleared the half-error targets on twelve of sixteen overall scores.
Both precision measures at both cutoffs remain below target.
At ten, even finding every label in the same 3,865 returned positions would yield only 11.38% micro precision.
Returning fewer citations would change the tradeoff and could lose relevant messages.
We kept the cutoff fixed.

## Generalization

At the category level we met 26 of 36 targets, including six ties with perfect scores.
Across both levels we met 38 of 52.
The remaining gaps were the ten precision measures and four implicit connection measures at ten.
On those 18 questions, any hit and mean recall reached 83.33%, MRR reached 52.87% and nDCG reached 60.13%.
The corresponding targets were 86.11%, 84.72%, 63.90% and 68.77%.

We used the published persona for development.
An initial version with a larger keyword weight and a smaller speaker bonus only for keyword matches found 342 complete hits at five and 372 at ten.
We screened fifteen combinations of keyword weight and speaker preference using cached similarities and PostgreSQL term matches.
The screening calculation used local dot products, which can break close ties differently from PostgreSQL.
We chose 0.1 for keyword coverage and 0.12 for personal or advice speaker matches.
This keeps a moderate preference for the likely speaker, including on paraphrases, with half that preference for the user on general questions.
Larger bonuses increased losses on questions about assistant advice or statements attributed to the wrong speaker.
The reported scores use the live reader.

We froze the rule before running the next persona in all six directories.
This changed the denominator to 378 of 522 questions with 436 relevant positions.
No scored question text appeared in both filesets.
The same generator produced both, and 192 distinct message texts appeared in both sets of histories.
Two personas cannot support a reliable population interval.
We have no matching external run for the second persona.

| Limit | Reader | Any | All | Recall | MRR | nDCG |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 5 | Hybrid | 339 | 328 | 88.23 | 74.07 | 76.79 |
| 5 | Hybrid with MiniLM | 344 | 333 | 89.55 | 75.40 | 78.22 |
| 5 | Passages | 359 | 349 | 93.65 | 85.56 | 86.74 |
| 10 | Hybrid | 366 | 359 | 95.90 | 75.07 | 79.45 |
| 10 | Hybrid with MiniLM | 367 | 363 | 96.56 | 76.28 | 80.71 |
| 10 | Passages | 372 | 370 | 98.15 | 86.02 | 88.31 |

Against the reranker, passages gained 22 complete hits and lost six at five.
At ten it gained nine and lost two, one implicit connection and one preference.

## Where passage ranking falls short

The [LongMemEval-S comparison](../personal-history/quantities.md) indexes only the first 256 characters of each user message, with no assistant vectors.
On the same 470 questions, passage ranking achieved 288 complete hits at five and 357 at ten.
Against hybrid with reranking and a cap of twelve, that meant six gains and 112 losses at five, seven gains and 62 losses at ten.
The task, indexing policy and history size all differ from ConvoMem.
This comparison cannot isolate the cause.
Keep the existing hybrid reader for that workload.
Passages mode is opt-in.

## Measurement conditions

For ConvoMem we used one isolated history per question.
Every original message becomes a passage including its speaker prefix.
We embedded both speakers locally with Nomic q8 in batches of eight unique texts sorted by length within each persona, including the unscored histories for fixed batch membership.
Each search was scoped to one source with exact vector comparisons.
The two hybrid controls allowed twelve citations per conversation with and without local MiniLM.
All three modes requested ten results.
We checked every returned citation and read its text back, covering 11,567 reads on the published sample and 11,297 on the second.
We compared exact speaker and text pairs after flattening the original conversations in order, counting every matching position.
Answers, categories, annotations and scenario descriptions never enter ranking.

For a separate cost check we used the [mixed and overlapping terms](../personal-history/personal-tail.md#timing-check) on ten million synthetic passages.
Each request returned the first ten hits without a source restriction or application cache.
We used a fixed vector, no model inference and a read-only local PostgreSQL transaction.
The second persona was still embedding.
Each query ran four warmup pairs and 100 measured pairs in alternating order.
Medians average the two middle observations and percentiles use nearest rank.
Times are in milliseconds.

| Terms | Reader | Median | p95 | p99 |
| --- | --- | ---: | ---: | ---: |
| Mixed | Hybrid, cap twelve | 12.25 | 12.65 | 12.80 |
| Mixed | Passages | 9.38 | 9.77 | 9.90 |
| Overlapping | Hybrid, cap twelve | 18.79 | 19.74 | 19.83 |
| Overlapping | Passages | 15.97 | 16.83 | 17.13 |

The readers return different results.
Paging to exhaustion produced 74 and 155 hybrid citations and 512 passage citations for each query.
Each timed response matched its own reader's first ten.
These measurements cannot establish end-to-end speed or retrieval quality at that scale.

## Reproduction

The [manifest](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/convomem-files.json) now pins five personas, thirty original file hashes and the reference report.
For offline scoring use the checked-in positions without any downloads.

```sh
node experiments/memory-bench/compare-convomem.mjs
node --test tests/memory-bench.test.mjs
```

To reproduce this historical ranking use commit `0a78fce` for the following commands.
For live scoring use [the disposable PostgreSQL configuration](../README.md#how-to-run-it) and [local models](../passages/deep-messages.md#method-and-limitations).
Download the original files under the terms of the [dataset](https://huggingface.co/datasets/Salesforce/ConvoMem).
The harness verifies file hashes before opening the database.

```sh
dir=$(mktemp -d)
export dir EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from "node:fs";
const m=JSON.parse(readFileSync("experiments/memory-bench/data/convomem-files.json"));
async function save(url,name) {
  const res=await fetch(url);
  if (!res.ok) throw Error(String(res.status));
  writeFileSync(process.env.dir+"/"+name,new Uint8Array(await res.arrayBuffer()));
}
const file="convomem-525-retrieval.json";
await save("https://raw.githubusercontent.com/Markgatcha/memos/"+m.reportRevision+"/docs/artifacts/"+file,file);
const base="https://huggingface.co/datasets/Salesforce/ConvoMem/resolve/"+m.revision+"/core_benchmark/evidence_questions/";
for (const [i,sample] of m.samples.entries()) for (const key of Object.keys(sample.files)) {
  const n=key==="changing"?2:1;
  await save(base+key+"_evidence/"+n+"_evidence/"+sample.file,i+"-"+key+".json");
}
JS
for sample in published second; do
  node experiments/memory-bench/convomem.mjs "$dir" "$sample" > "$dir/$sample.jsonl"
  cmp "$dir/$sample.jsonl" "experiments/memory-bench/data/convomem-$sample.jsonl"
done
```

For the transfer check use the [pinned LongMemEval input](../README.md#how-to-run-it) in the same directory.

```sh
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --passages > "$dir/direct.jsonl"
cmp "$dir/direct.jsonl" experiments/memory-bench/data/longmemeval-passages.jsonl
```
