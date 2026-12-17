# Expanding a local search

To reproduce this historical result, run the reader at `62e225e`.
See [repeated matches](../conversation-ranking/repeated.md) for the current order.

Asking for more results used to repeat the keyword and vector search when the first page had stopped at a decisive winner or had only scored the first ten conversations.
For short deep searches the local reader now resolves up to 21 citation IDs, including one lookahead.
Only the initial 11 need text and attribution on the first read.
The extra work up front can cost time even if the caller never asks for more.

The cache keeps IDs and numeric scores in database order separately from the ranked page.
It keeps no excerpts in that entry.
An expansion needs the same query, filters, vector and database snapshot.
The reader loads the required IDs again, checks the snapshot in that statement and uses the visible text and attribution.
A missing row or stale snapshot forces a new search.
The original scoring batches still decide the order, including the protected first five.

## Public histories

Each row has 216 timed pairs.
Numbers are milliseconds for v0.119.1 and v0.119.2, in that order.

| Requests | Initial median | Follow-up median | Follow-up p95 | Speedup | Total median | Total p95 | Total faster out of 216 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| One to five | 36.44 / 36.63 | 25.35 / 18.42 | 51.17 / 44.27 | 1.38x | 57.20 / 52.90 | 72.17 / 61.96 | 177 |
| Five to twenty | 8.42 / 8.47 | 32.13 / 25.44 | 38.73 / 29.59 | 1.26x | 40.71 / 33.77 | 49.98 / 40.44 | 216 |

All 440 pairs matched, including warmups.
The change avoided 142 repeat database rankings for one to five and 216 for five to twenty after warmup.
The earlier reader already had the full order for the other 74 first results.
Neither sequence reached twice the speed on any timed follow-up.
The first request got slightly slower at the median for both sizes.

## Ten million synthetic passages

Each row measures a five-result search followed by a twenty-result search.
Numbers are milliseconds for v0.119.1 and v0.119.2, in that order.
Speedup divides the follow-up medians.

| Query | Run | Initial median | Follow-up median | Follow-up p95 | Speedup | Total median | Total p95 | Total faster out of 28 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Case | First | 30.28 / 31.27 | 21.24 / 14.00 | 24.88 / 16.38 | 1.52x | 51.91 / 45.73 | 118.57 / 110.71 | 21 |
| Topic | First | 47.47 / 44.43 | 35.17 / 15.26 | 40.14 / 19.15 | 2.30x | 84.28 / 59.29 | 280.91 / 352.52 | 22 |
| Ceramic | First | 260.70 / 261.02 | 250.41 / 16.62 | 272.83 / 16.98 | 15.07x | 516.14 / 277.64 | 566.74 / 330.19 | 28 |
| Case | Repeat | 30.21 / 30.77 | 21.17 / 13.93 | 24.67 / 16.04 | 1.52x | 51.57 / 44.72 | 116.70 / 113.93 | 21 |
| Topic | Repeat | 51.43 / 44.29 | 35.09 / 15.18 | 39.11 / 18.98 | 2.31x | 84.79 / 59.11 | 283.36 / 356.63 | 21 |
| Ceramic | Repeat | 259.01 / 255.71 | 250.22 / 16.51 | 261.44 / 17.33 | 15.16x | 510.56 / 272.17 | 561.26 / 325.51 | 28 |
| Case | Reversed | 30.19 / 30.42 | 21.07 / 13.98 | 23.71 / 16.40 | 1.51x | 51.95 / 45.24 | 58.55 / 56.70 | 26 |
| Topic | Reversed | 44.97 / 47.40 | 35.02 / 15.07 | 38.19 / 16.40 | 2.32x | 83.08 / 62.80 | 97.38 / 76.79 | 27 |
| Ceramic | Reversed | 258.32 / 255.80 | 250.56 / 16.42 | 284.76 / 16.79 | 15.26x | 510.09 / 272.23 | 583.48 / 433.23 | 28 |

The first two runs had worse total p95 on topic queries.
Both gave the new reader the first visit to the same two slow queries.
Reversing the order improved total p95 for topics, but both readers also saw much faster first visits.
Cache state can vary between runs, so these measurements cannot isolate the cause of the tail change.

Combining the first and reversed runs gives each reader the same number of first visits to every query.
The same-order repeat stays separate.
All 168 timed follow-ups in this comparison were faster, and the complete sequence was faster in 152.
All 288 pairs across the three runs matched, including warmups.

| Query | Follow-up median | Speedup | At least twice as fast out of 56 | Total median | Total p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Case | 21.24 / 14.00 | 1.52x | 2 | 51.95 / 45.25 | 114.45 / 97.43 |
| Topic | 35.12 / 15.19 | 2.31x | 50 | 83.26 / 62.80 | 243.59 / 162.06 |
| Ceramic | 250.43 / 16.53 | 15.15x | 56 | 513.64 / 273.58 | 583.48 / 341.51 |

The largest benefit comes from avoiding an expensive repeat search for a common term.
Even there, the caller still pays for the initial search.
No median for the two requests combined reached twice the speed.

## Protocol

Compare against `f164da9` on local PostgreSQL 17 with q8 models and three additional scoring workers.
Each sequence gets a fresh ranking cache on a read-only repeatable-read snapshot.
Both readers get the same precomputed query vector and separate model score caches.
Check the full initial and expanded responses across readers, including attribution and continuation.
Also check that each expanded response starts with the initial hits.
Totals use the sum of the two measured times for each sequence before computing percentiles.
Timings exclude query embedding, transport and setup.

Use every ninth eligible LoCoMo question in corpus order across all ten histories, starting at zero, with exact vector search.
Alternate reader order and discard the first four questions from timing.
Run one to five before five to twenty on each question, so the second sequence can reuse model scores.
Check all final conversation IDs against the [deep replay](../conversation-ranking/depth.md).

Use the existing indexed synthetic archive and the track plus case, topic or ceramic queries from [the candidate reuse benchmark](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/compare-reuse.mjs).
Run 16 queries per group twice with reversed reader order.
Exclude the first two queries of each group in each round after checking the results.
Repeat in a new process against the same database without flushing storage caches.
In a third process reverse the reader order for every pair, including the first visit.
Compare expanded response digests across rounds and runs.
These local comparisons measure expansion against an earlier Tbrain release.
They cannot establish a lead over other products, better evidence coverage or gains on new questions.

Run `node experiments/memory-bench/compare-prefix.mjs` to check the saved samples.
For new runs, follow the [setup instructions](../README.md#how-to-run-it) and set `previous` to the control checkout with dependencies installed.
The scale command requires a local PostgreSQL socket, the port and a disposable synthetic database named `tbrain_ten_million`.

```sh
bench=experiments/memory-bench
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3 EMBEDDING_THREADS=6
node "$bench/time-prefix.mjs" "$dir/locomo10.json" "$previous" --expand > "$dir/expanded.jsonl"
node "$bench/compare-prefix.mjs" "$dir/expanded.jsonl" --expand
node "$bench/time-prefix.mjs" "$socket" "$previous" --scale "$port" > "$dir/scale.jsonl"
node "$bench/compare-prefix.mjs" "$dir/scale.jsonl" --scale
node "$bench/time-prefix.mjs" "$socket" "$previous" --reverse-scale "$port" > "$dir/reverse.jsonl"
node "$bench/compare-prefix.mjs" "$dir/reverse.jsonl" --reverse-scale
```
