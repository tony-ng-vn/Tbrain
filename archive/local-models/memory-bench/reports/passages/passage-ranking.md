# Ranking detailed passages and unindexed replies

Local passages mode in v0.103.0 found all supporting messages in the first ten results on 386 of 387 questions from the [published ConvoMem sample](../public-benchmarks/convomem.md).
The previous release covered 378, and the [published Markgatcha/memos run](https://github.com/Markgatcha/memos/blob/a2e30a68004fa5746297387bbee82e3f1966f558/docs/artifacts/convomem-525-retrieval.json) covered 340.
We used the published rankings without rerunning the other system.
The new reader met 42 of 52 targets on this sample, up from 38.
This includes six ties on perfect scores.
All ten remaining targets concern precision.
These results describe citation retrieval on short synthetic histories.
They cannot establish answer quality, abstention behavior or an overall competitive lead.

See [brief passage search](brief.md) for the optional shorter page and a fourth persona.

## Paired replays

The table compares v0.102.0 and v0.103.0 at the same result limits.
A first hit needs any supporting message.
Complete coverage needs every supporting message.
The numbers in parentheses count gains and losses separately.

| History | Questions | First hit | Complete at five | Complete at ten |
| --- | ---: | ---: | ---: | ---: |
| Published | 387 | 296 / 333 | 362 / 376 (+16, -2) | 378 / 386 (+8, -0) |
| Second | 378 | 299 / 325 | 349 / 369 (+21, -1) | 370 / 377 (+7, -0) |
| Third | 414 | 321 / 355 | 379 / 403 (+24, -0) | 401 / 412 (+11, -0) |
| LongMemEval-S | 470 | 260 / 324 | 288 / 362 (+85, -11) | 357 / 411 (+63, -9) |

We developed the rule on the published persona and the reused LongMemEval histories.
We froze the weights before examining the new rankings for the second and third personas.
The second persona also appeared in the previous study.
The third is the next person with files in all six sampled categories.
The same generator produced all three personas.
We cannot estimate uncertainty across people reliably from three examples.

The third persona contributed 515 questions and 486 matching evidence positions on 414 scored questions.
We excluded 101 questions without exact speaker and text matches, following the [original protocol](../public-benchmarks/convomem.md#same-questions-and-evidence).
Two of the 414 questions repeated text from the earlier scored questions.
Excluding those two rows (zero-based indices 281 and 291), coverage at ten improved from 400 to 410 of 412.
The two remaining misses concerned implicit connections.

On the published sample all 18 implicit connection questions had complete evidence at ten.
Mean reciprocal rank reached 65.87% and normalized discounted cumulative gain reached 72.71%.
The thresholds are 63.90% and 68.77%.
Only one changing fact question still lacked a required message across the full sample.
One example can move this small category by several points.

For [LongMemEval-S](../personal-history/quantities.md) we indexed the first 256 characters of each user message and left assistant messages without vectors.
The previous hybrid reader with local reranking and a per-conversation cap of twelve still leads with 394 complete hits at five and 412 at ten.
Use hybrid for that workload.
The new ranking changes only local passages mode.

## What precision would require

Micro precision divides matching positions by returned positions.
Each number below is a percentage for the new reader.
We also show the minimum number of results needed to retain every matching position already retrieved at ten, assuming a scorer that knows exactly where the last relevant result falls for each question.

| History | One result | Two results | Five results | Ten results | Retrieved labels | Shortest prefixes | Returned at ten |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Published | 86.05 | 52.58 | 22.17 | 11.36 | 439 | 579 | 3,865 |
| Second | 85.98 | 52.51 | 22.59 | 11.51 | 435 | 569 | 3,779 |
| Third | 85.75 | 52.90 | 22.96 | 11.72 | 484 | 655 | 4,130 |
| LongMemEval-S | 68.94 | 56.70 | 31.49 | 17.32 | 814 | 1,409 | 4,700 |

On the published sample, cutting every list to one result would leave only 281 complete hits.
The 579-position diagnostic would preserve all 439 retrieved labels and yield 75.82% micro precision.
It uses the labels and cannot serve as a ranking rule.
The reader still returns the requested page and never sees those labels.
Any future stopping rule must report coverage losses alongside precision.

## How the ranking changed

The reader uses the existing [candidate set and speaker preferences](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/docs/tbrain.md#ranking-individual-messages).
It counts distinct terms in each passage's PostgreSQL English text search vector.
For the first 24 distinct terms it adds up to 0.24 for user messages or questions about assistant advice, and up to 0.16 otherwise.
This favors a detailed account over a short follow-up, but it can also favor a verbose tangent over a brief correction.

When some keyword matches lack embeddings, a generic question can outrank an unindexed reply that directly answers it.
The reader calculates the fraction of eligible keyword candidates with missing vectors.
It uses twice this fraction, capped at one, as the weight on an alternative bonus and the remaining weight on the distinct term bonus.
With no keyword matches it uses the distinct term bonus alone.
At full weight the alternative adds 0.08 for an opening and up to 0.15 for coverage of the question's terms.
For an unindexed assistant reply on advice or shared discussion queries, the coverage contribution becomes 0.2 plus up to 0.4 for term coverage.
The base similarity, speaker and keyword scores still apply.
A missing embedding is different from an indexed passage outside the nearest neighbors.

We screened alternative scores on cached candidates before replaying the reader.
Adding a MiniLM logit divided by 100 to the existing passage score on up to twenty candidates reduced complete hits at ten from 378 to 376 on the published sample.
A second embedding with preference and constraint wording also reduced coverage in the trial.
An early vocabulary bonus that skipped other speakers on most questions gained eight hits and lost four at ten, all four involving assistant evidence.
We then varied the cap, both weights and whether to retain early results.
We kept the 24-term cap, allowed both speakers to benefit and omitted position protection.
Selection on the same data can overstate the gain.

## Cost

On the [ten-million-passage fixture](../public-benchmarks/convomem.md#measurement-conditions), we alternated the previous and updated passage readers for four warmup and 100 measured pairs per query after the replays finished.
We requested the first ten hits with a fixed vector and no application cache or inference.
Each reader returned the same 512 citations in the same order across pages for each query.
The timings measure the extra work on this synthetic distribution, without testing the benefit of a changed ranking.

| Query | Median ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: |
| Mixed | 8.69 / 9.05 | 9.11 / 9.43 | 9.19 / 9.58 |
| Overlapping | 15.64 / 15.73 | 16.23 / 16.56 | 16.36 / 16.99 |

## Reproduce

Run the following from the repository root for offline scores and validation.

```sh
node experiments/memory-bench/compare-passage-ranking.mjs
node --test tests/memory-bench.test.mjs
```

For a live run, use the [loopback PostgreSQL setup and pinned LongMemEval file](../README.md#how-to-run-it).
Use the download block in [the original report](../public-benchmarks/convomem.md#reproduction) with the current manifest and stop before its replay loop.
Put the LongMemEval input at `$dir/s.json`.
All six hashes per persona are checked before database setup.
The final command checks all fields including unchanged controls, message positions and labels.

```sh
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
for sample in published second third; do
  node experiments/memory-bench/convomem.mjs "$dir" "$sample" > "$dir/$sample.jsonl"
done
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --passages > "$dir/direct.jsonl"
node experiments/memory-bench/compare-passage-ranking.mjs "$dir/published.jsonl" "$dir/second.jsonl" "$dir/third.jsonl" "$dir/direct.jsonl"
```

The controls for the first two personas come from the previous release.
The third control uses the same benchmark harness with the reader from `0a78fce`.
The stored files contain numeric positions and benchmark identifiers without conversation text.
