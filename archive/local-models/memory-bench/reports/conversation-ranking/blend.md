# Ranking by keyword strength and vector similarity

This report measures v0.90.0.
See [nearby search terms](adjacent.md) for the change in v0.91.0.

On LoCoMo the local reader retrieved a relevant conversation first on 96 more questions out of 1,978.
Switching from wide hybrid to blend gained 157 first hits and lost 61.
It returned the same citation set for each question and verified 19,780 citation reads across the first five results of each mode.

## LoCoMo results

Numbers are percentages except the paired 95% bootstrap intervals, which are changes in percentage points.
The [published comparison](https://arxiv.org/html/2606.04194v1#S7) uses e5-large-v2 with BM25 in Table 4.
We did not rerun that system.
The targets halve its remaining error on each measure.

| Measure | Wide | Blend | Paired interval | Published | Target |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hit at 1 | 70.07 | 74.92 | 3.39 to 6.53 | 75.20 | 87.60 |
| Recall at 3 | 83.77 | 84.95 | 0.25 to 2.06 | 84.60 | 92.30 |
| Recall at 5 | 89.11 | 89.39 | -0.26 to 0.81 | 89.40 | 94.70 |
| Reciprocal rank | 80.41 | 83.30 | 2.09 to 3.80 | 83.50 | 91.75 |
| nDCG at 5 | 80.58 | 82.74 | 1.53 to 2.86 | 82.90 | 91.45 |

The first six conversations gained 65 first hits on 1,154 questions.
The last four gained 31 on 824 questions, from 69.05% to 72.82%.
Their fractional recall at five fell from 89.83% to 89.72%.
The overall interval for recall at five includes zero.
The small numerical lead over the published recall at three does not establish superiority.

## LongMemEval-S results

The same 470 non-abstention questions use either the opening user message or every user turn for vector indexing.
Each pair compares wide hybrid with blend at the same indexing and reranking settings.
The first column of counts requires any relevant conversation first.
Complete coverage requires all relevant conversations by the stated cutoff.

| Index | MiniLM | First hit | Complete at 5 | Complete at 10 | Session nDCG at 10 |
| --- | --- | ---: | ---: | ---: | ---: |
| Opening | Off | 428 / 430 | 436 / 436 | 454 / 453 | 0.94120 / 0.95261 |
| Expanded | Off | 428 / 439 | 437 / 437 | 455 / 458 | 0.95046 / 0.96129 |
| Opening | On | 428 / 430 | 449 / 448 | 462 / 462 | 0.96041 / 0.96297 |
| Expanded | On | 428 / 439 | 451 / 450 | 467 / 467 | 0.96457 / 0.97036 |

For the expanded index with MiniLM, two questions became complete and three lost complete coverage at five.
At ten, one gain and one loss kept the same total.
The [half-error targets](../README.md#the-first-measurable-gap) are 462 complete at five, 467 at ten and 0.98470 nDCG at ten.
The existing wide reader remains stronger on complete top-five coverage.
Complete message hits at five without MiniLM fell from 267 to 266 on each index.
With MiniLM they stayed at 269 on opening and 267 on expanded.
The full replay checked 115,803 citation reads across both indexes and three searches per question.

## What changes

Local `--mode blend` selects the same candidates and citation IDs as `--mode hybrid --wide` for the same keyword matches and vector neighbors.
It can change the leading result.
Up to forty keyword and forty semantic conversations enter the union after existing filters.
The source, speaker, time, redaction and deletion checks are unchanged.
Each conversation gets one citation.
Optional reranking starts with the new order and preserves its first hit.
Plain wide hybrid search still retains its original leading keyword match.

Use the keyword score already computed across eligible passages and the best eligible neighbor similarity.
A conversation absent from one list receives zero keyword strength or the 0.40 similarity cutoff for that list.
Standardize each signal over the union before pagination, using the population standard deviation.
A constant keyword score contributes zero.
Use at least 0.025 as the similarity divisor to avoid amplifying tiny differences.
Add the standardized keyword score to 0.8 times the standardized similarity, limiting the similarity penalty to one standard deviation before weighting.
With no keyword matches, use similarity alone.
The SQL adds window calculations over at most eighty rows and no new model calls.
Missing embeddings and unrelated conversations sharing a topic can still change the order of good matches.

## Study design

The [LoCoMo release](https://github.com/snap-research/locomo/tree/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376) has ten conversations with 272 sessions and 5,882 dialogue turns.
We isolated one conversation per transaction, indexed both speakers' turns with their names, and excluded summaries, images, dates, answers and labels from search.
The [reference loader](https://github.com/Chrislysen/opsem/blob/68186a45882dd85ea66fcc70ee38ba28f6de9a90/locomo.py) requires complete dialogue identifiers.
Eight of 1,986 questions had no usable references.
The 1,978 scored questions include adversarial cases.
The [reference metrics](https://github.com/Chrislysen/opsem/blob/68186a45882dd85ea66fcc70ee38ba28f6de9a90/tune13_interaction.py) count fractional session recall, reciprocal rank of the first relevant result and binary nDCG with log2(rank + 1) discounts.
A missing relevant result contributes zero.
The paired intervals use 4,000 resamples of entire conversations.
There are only ten independent clusters.

An earlier offline experiment used full-history BM25 and all turn vectors.
The new reader uses the bounded PostgreSQL candidate lists and its existing keyword scorer.
We compared 162 combinations of weights, missing similarity values, lexical transformations and similarity penalties on saved signals from the first six conversations and the LongMemEval development histories.
We checked three additional similarity divisor floors on the same data.
We inspected the last four conversations and reserved LongMemEval histories after choosing the settings.
Earlier experiments included these histories and the intervals omit selection effects.
An initial LoCoMo pilot used random identifiers.
Changing to deterministic IDs changed the first result on five questions, so all paired comparisons use the same stable IDs.

Both replays use local PostgreSQL with exact vector selection within each isolated history, q8 Nomic embeddings and the unmodified questions.
LoCoMo verifies full citation ID sets, each returned text and the read instruction for up to five hits per mode.
LongMemEval checks every citation against the original wide results, reads each one and compares the five-result page with the first twenty.
Its reranking pass uses MiniLM with three additional workers.
The LongMemEval run reuses q8 document embeddings computed in the same batches.
Neither benchmark measures answer accuracy, abstention safety or performance on an approximate index at scale.

## Local cost

The [timing pairs](../../results/conversation-ranking/blend-times.jsonl) used the [ten-million-passage synthetic archive](../runtime/scale.md) on local PostgreSQL 17 with 64 MB work memory.
Each request fetched twenty results without reranking or a result cache.
We precomputed each query embedding and timed the archive search call, excluding embedding inference, transport and citation readback.
Queries used ceramic, track followed by 3 + 17 times the iteration, and topic with the same suffix.
Each round alternated which reader ran first and excluded the first two pairs per family.
The second round reversed the order for every pair.
All 162 pairs returned twenty distinct conversations per mode.

| Query family | Measured pairs | Wide median / p95 ms | Blend median / p95 ms | Blend faster |
| --- | ---: | ---: | ---: | ---: |
| track | 50 | 14.70 / 192.41 | 14.90 / 190.11 | 25 |
| topic | 50 | 39.60 / 309.68 | 39.76 / 307.55 | 25 |
| ceramic | 50 | 198.68 / 215.08 | 198.39 / 210.39 | 26 |

Percentiles use nearest ranks.
The apparent track advantage reversed with execution order.
The sample shows no consistent speedup and is too small for a reliable tail estimate.

## Reproduction

Run `node experiments/memory-bench/compare-blend.mjs` for the offline report.
For a live replay of this version, check out `3ca0d71` and use the [wide test database and pinned LongMemEval input](wide.md#reproduce) and set `dir` to the directory holding s.json.

```sh
curl -fsSL https://raw.githubusercontent.com/snap-research/locomo/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376/data/locomo10.json -o "$dir/locomo10.json"
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/locomo.mjs "$dir/locomo10.json" > "$dir/locomo.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --blend > "$dir/opening.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --blend --all-users > "$dir/expanded.jsonl"
node experiments/memory-bench/compare-blend.mjs "$dir/locomo.jsonl" "$dir/opening.jsonl" "$dir/expanded.jsonl"
```

The [LoCoMo file](../../results/public-benchmarks/locomo.jsonl) stores conversation and question positions, category, relevant sessions, wide session ranks and the new permutation.
The [opening](../../results/conversation-ranking/blend-opening.jsonl) and [expanded](../../results/conversation-ranking/blend-expanded.jsonl) files store two permutations per LongMemEval question relative to the existing wide citations.
