# Shorter first pages for named speakers

Local brief reranking can now show one full citation when the second comes from another conversation.
The runner-up stays at offset one.
Continue with the same query and options to check for corrections, missing context and conflicting evidence.

## Decision

A two-result cap for every eligible query lost 159 complete first pages in an exploratory simulation on timestamped LoCoMo.
Broad questions often need more context.
Instead, consider only narrow questions that would already return a pair under the [existing rule](support.md).
The leader must match a visible speaker named in the question and lead the original scoring batch by at least 1.5 points.
Both leading citations must have known, distinct episode IDs.

Defer the runner-up if it has no matching speaker.
Otherwise require a leading score of at least seven after the speaker bonus and either a six-point lead or a question beginning with "when" or "where".
Score differences are model-specific heuristics.
They do not measure factual certainty.
The full order, including [wide continuation ranking](followups.md), is decided independently of the shorter visible page.

## Evidence and cost

The [recorded page sizes](../../results/passages/single-pages.jsonl) use the [previous order](../../results/passages/followups.jsonl) from commit `1424094`.
The comparison includes all 1,986 timestamped questions across ten LoCoMo histories.
We counted complete coverage only when the first page included every annotated turn.
All 1,540 answerable questions count toward coverage, including those with missing labels.
All questions count toward cost.

| Histories | Shorter pages | Complete before and after | Median tokens before / after | Mean tokens before / after |
| --- | ---: | ---: | ---: | ---: |
| First | 28 | 99 / 152 | 168 / 165 | 283 / 275 |
| Two through six | 92 | 455 / 733 | 146 / 144 | 251 / 246 |
| Last four | 70 | 396 / 655 | 150 / 149 | 248 / 243 |
| All | 190 | 950 / 1,540 | 150 / 148 | 253 / 248 |

None of the 190 deferred turns carried an evidence label.
The full twenty wide results retained their order for every question.
The ordinary reranked top ten retained their order too.
The estimated first-page total fell from 502,353 to 491,779 tokens.
The saving averaged 5.32 tokens per question, with a 95% bootstrap interval of 4.56 to 6.26.
We resampled ten whole histories with replacement and divided the total saving by the number of questions in each sample.
We enumerated all 92,378 combinations, weighted by their number of distinct orderings.
This describes variation across these histories.
We examined all three groups while choosing the thresholds, so this is an exploratory comparison.
An annotation can miss a relevant correction, and the shorter page can cost another search when a reader needs the second result.

On the [120 Agent Memory Bench probes](../../results/passages/single-probes.jsonl), 17 pages shortened.
Complete first-page coverage stayed at 62 of 92 and median estimated context fell from 182 to 177 tokens.
The median search took 23.8 ms and p95 took 31.4 ms in one local run with resident q8 models, six embedding threads and three extra scoring workers.
All three costs remain above the [targets](../public-benchmarks/probes.md) of 106 tokens, 19.15 ms and 22.15 ms.
The probe questions overlap the first history.
This measures retrieval, and gives no result for generated answers or refusals.

We also repeated the ten-history comparison after removing timestamps from the indexed text.
This used the default speaker-and-text format in `locomo-fixture.mjs` with fresh document embeddings.
Of 1,986 first pages, 144 shortened.
Median context fell from 133 to 130 tokens with the same rounding convention.
Complete coverage stayed at 902 of 1,540, and no annotated turns were deferred.
This checks sensitivity to formatting on the same questions.

In a separate check, we [imported the 419 turns individually](../runtime/turn-ingest.md) and compared the readers on the same indexed data.
Every message had a separate episode, making the same-conversation safeguard less effective.
On those 120 questions, 24 pages shortened and the median fell from 170 to 167 tokens.
Complete first-page coverage stayed at 59 of 92, with no annotated turns deferred.

## Reproduction

Run `node experiments/memory-bench/compare-wide-passages.mjs --single` to score the stored data offline.
The scorer verifies the question order, permitted page transitions and independent probe citations.
It estimates tokens from newline-joined citation text at four Unicode characters per token, excluding metadata.

For a fresh replay, use the [probe setup](../public-benchmarks/probes.md#reproduce) and a disposable loopback test database.
Set `previous` to a checkout of `1424094` with dependencies installed.
The replay checks ordinary rank positions, reads the new wide page twice with a cache and follows the returned offset.
It compares all twenty citations against the previous reader, then verifies their labels and lengths against the offline records.
The recorded replay reused document vectors from the same q8 batches during fixture setup.

```sh
bench=experiments/memory-bench
export EMBEDDING_DTYPE=q8 EMBEDDING_THREADS=6 TBRAIN_RERANK_WORKERS=3
node "$bench/probe-bench.mjs" "$dir/locomo10.json" "$dir/probes.jsonl" --wide > "$dir/single-probes.jsonl"
node "$bench/named.mjs" "$dir/locomo10.json" --single "$previous" > "$dir/single-pages.jsonl"
node "$bench/compare-wide-passages.mjs" --single "$dir/single-pages.jsonl" "$dir/single-probes.jsonl"
```
