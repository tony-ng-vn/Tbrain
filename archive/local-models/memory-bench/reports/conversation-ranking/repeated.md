# Finding sustained discussions in deep search

A single passage can be very close to a question even when most of its conversation is unrelated.
When the first five conversations are insufficient, a second clue is whether several eligible passages also match.
The local reader now uses this clue in deep blend positions six through twenty.
The first five, the cited passage in each conversation, the set at twenty and the order after twenty stay fixed.

## Evidence at ten results

On LoCoMo, 1,978 questions have strict session and turn labels.
A hit needs one supporting session.
Fractional recall averages the proportion of required sessions found per question.
Complete coverage requires every supporting session.
We checked the [MemPalace files](../sources.md#mempalace-locomo) against the original questions, evidence and reported recall before applying the same stricter labels to both readers.

| Reader or published file | Hit | Fractional recall | Complete coverage |
| --- | ---: | ---: | ---: |
| MemPalace hybrid | 92.62% | 88.86% | 84.68% |
| Hebb Mind BGE large with reranking | 95.75% | 91.67% | 87.41% |
| Tbrain v0.119.2 | 98.08% | 95.45% | 92.16% |
| Tbrain v0.120.0 | 98.18% | 95.53% | 92.42% |

Complete coverage rose from 1,823 to 1,828 questions, with ten gains and five losses.
The change was 0.25 percentage points with a paired 95% interval of 0.04 to 0.44.
The count with at least one hit rose from 1,940 to 1,942, with four gains and two losses.
Fractional recall improved for 13 questions and fell for 13, with a mean change of 0.09 percentage points and a paired interval of -0.03 to 0.22.

| LoCoMo category | Questions | Complete gains | Complete losses |
| --- | ---: | ---: | ---: |
| Multi-hop | 281 | 5 | 2 |
| Temporal | 321 | 3 | 1 |
| Open domain | 89 | 1 | 1 |
| Single-hop | 841 | 0 | 0 |
| Adversarial | 446 | 1 | 1 |

Of the 150 incomplete results, 36 missed every supporting session and 114 retrieved some.
In 28 of the 36 misses, at least one supporting session appeared by position twenty.
Another 75 of the 114 partial results had every supporting session by twenty.

The third history lost one complete result without a gain.
The ninth gained three and lost three.
Adversarial questions count for retrieval when they carry labels.
Retrieving the labeled conversation does not measure whether a reader rejects a false premise.

The MemPalace hybrid file has 303 incomplete results.
Half its error permits at most 151 incomplete results on these questions.
Tbrain had 150, a margin of one question against this integer budget.
The paired 95% interval for the margin against half the hybrid error was -0.88 to 1.02 percentage points.
We resampled ten whole histories with replacement 4,000 times, recalculating both errors on each sample.
The point estimate clears this one threshold, but the interval includes a miss.
Halving the corresponding Hebb Mind error allows only 124 incomplete results, leaving a gap of 26.

The stronger published 92.4% MemPalace BGE result is fractional recall with no matching question file in that snapshot.
Its half-error reference is 96.2%.
The [Hebb Mind report](../sources.md#hebb-mind-session-retrieval) gives a 95.8348% fractional recall target.
Hebb Mind can count related turns and repeat sessions in a different evidence budget.
These comparisons do not establish answer quality or a lead across all products.

## What changed

Use the existing nearest-neighbor scan after source, role, date and withdrawal filters.
For each conversation take the cosine similarity of its fifth closest eligible passage in the scan, or 0.4 if fewer than five reach the cutoff.
The regular scan considers up to 200 neighbors.
The bounded small-source path can consider all its eligible passages.
The signal can miss passages that did not make the scan.
No additional passages are returned.

Use the signal only if at least half of the conversations in the first twenty exceed the floor and no eligible keyword candidate in the shortlist lacks a vector.
Standardize the similarities over that window and add them with weight 0.4 to the [previous deep score](depth.md).
If the scores are constant the bonus is zero.
A short cached search saves the new numeric values alongside the existing scores so expansion reproduces the full order.
No new model call is required.

This heuristic can favor repetitive or long sessions over a single important correction.
Five close passages are not five independent sources.
The shortlist check detects some indexing gaps but cannot establish coverage outside it.

## Selection and transfer

We screened individual features with eight weights on the first six LoCoMo histories.
They included several neighbor ranks, counts, lexical strength, speaker matches, passage and session length, location within a session and scores for different context widths.
We checked two promising alternatives on the last four histories.
Counting related passages gained five complete results on those six histories, then gained none and lost one any-hit result on the other four.
The fifth match gained two and three complete results respectively and one additional any-hit result in each group.
The last four histories have appeared in earlier experiments and informed this choice.
All ten histories are development evidence.

On LongMemEval-S the first version lost one complete result among 470 questions with all user messages indexed.
Replies in this setup have no vectors.
The same experiment left the openings-only order unchanged.
This motivated the missing-vector check.

With the safeguard, both LongMemEval-S replays were byte-identical to the prior release across all 470 questions per index.
With all user messages indexed, 460 questions had all supporting sessions in ten results and 267 had all supporting messages.
With just the openings indexed, those counts were 456 and 269.
This check used the same public release and informed the safeguard.
It does not establish transfer to a new corpus.

## Latency

The LoCoMo comparison used local PostgreSQL 17 with exact vector ranking and resident q8 models.
Sample every ninth eligible question in order and alternate which reader runs first.
Check all 220 pairs against both full replays, then discard the first four pairs from timing.
The two readers used the same precomputed query vector and scorer, without result or model score caching.
Timing includes retrieval and scoring, excluding model startup, query embedding, transport and follow-up requests.

| Reader | Median ms | p95 ms | Hits out of 216 | Hits by 100 ms | Hits by 150 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Prior deep | 81.79 | 102.75 | 212 | 193 | 212 |
| With repeated matches | 82.23 | 103.14 | 213 | 191 | 213 |

The new order found one additional hit in this subset but returned two fewer hits by 100 ms.
The small latency differences on a shared machine do not establish a reliable timing improvement.

### Ten million synthetic passages

Both readers returned identical first pages and expanded responses for all 96 pairs in the [scale protocol](../runtime/expansion.md).
Every expanded response digest also matched the saved earlier run.
Both readers reused the shortlist for every follow-up.
This checks compatibility on the indexed fixture, which did not exhibit an order change.
It does not measure ranking quality.

Times below cover both requests combined, from five to twenty results, in milliseconds.
Each group has 28 timed pairs after warmup.

| Query | Prior median | New median | Prior p95 | New p95 | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Case | 46.14 | 45.68 | 111.22 | 113.88 | 14 |
| Topic | 72.64 | 71.89 | 260.85 | 347.92 | 14 |
| Ceramic | 287.57 | 293.24 | 826.59 | 387.03 | 11 |

The topic p95 increased by 87.07 ms and the ceramic p95 fell by 439.56 ms.
Only 39 of 84 timed pairs were faster.
The first visit to a query can pay more of the storage cost, even when the readers alternate.
These results do not show a general speedup.

## Reproduction

Use the [isolated PostgreSQL setup](../README.md#how-to-run-it) and the [LoCoMo input](blend.md#reproduction).
Set `previous` to a checkout of `62e225e` with dependencies installed.
The recorded replays used the same stored q8 document vectors as the earlier experiments.
Run the timing command separately from other workloads.

```sh
bench=experiments/memory-bench
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3 EMBEDDING_THREADS=6
node "$bench/locomo.mjs" "$dir/locomo10.json" --deep-blend > "$dir/locomo.jsonl"
node "$bench/episodes.mjs" "$dir/s.json" --all-users --deep-blend > "$dir/expanded.jsonl"
node "$bench/episodes.mjs" "$dir/s.json" --deep-blend > "$dir/opening.jsonl"
node "$bench/locomo.mjs" "$dir/locomo10.json" --time-depth "$previous" > "$dir/timed.jsonl"
node "$bench/compare-depth.mjs" --repeated "$dir/locomo.jsonl" "$dir/expanded.jsonl" "$dir/opening.jsonl" "$dir/timed.jsonl"
```

Use the same disposable synthetic database and socket as the scale protocol.

```sh
node "$bench/time-prefix.mjs" "$socket" "$previous" --scale "$port" > "$dir/scale.jsonl"
node "$bench/compare-prefix.mjs" "$dir/scale.jsonl" --repeated
```

Run `node experiments/memory-bench/compare-depth.mjs --repeated` for the stored scores.
Run `node experiments/memory-bench/compare-prefix.mjs experiments/memory-bench/data/repeated-scale.jsonl --repeated` for the stored scale timings.
Each order file contains question keys and permutations of positions six through twenty relative to the previous deep ranking.
The checker rejects missing questions, repeated positions, changed prefixes, different citations in LongMemEval-S and timed top tens that disagree with the full replay.
