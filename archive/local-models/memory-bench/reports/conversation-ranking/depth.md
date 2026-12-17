# Finding more supporting conversations at ten results

To reproduce this historical result, run the reader at `e918de8`.
See [repeated matches](repeated.md) for the current order.

Use `--mode blend --deep --limit 10` to look for support outside the first ten matches.
The first five remain identical to [combined scoring](combined.md).
The extra pass only affects positions six through twenty.

## Reading the scores

A hit means at least one supporting session appeared among the ten results.
Fractional recall measures the share of each question's supporting sessions retrieved, then averages over questions.
Complete coverage requires every supporting session.
All three metrics use 1,978 LoCoMo questions with strict evidence labels.
For bounded percentages we test whether the remaining error is at most half the published error.

The [Hebb Mind v4 matrix](../sources.md#hebb-mind-session-retrieval) includes seven model settings.
BGE large with reranking led on both hit rate and fractional recall.
Hebb Mind can count related turns with ten primary memories and can repeat sessions.
Tbrain returns one citation per distinct session.
The comparisons use reported retrieval results and matching questions, with different evidence budgets.
We did not run the competing services or evaluate answer quality.

The two [MemPalace files](../sources.md#mempalace-locomo) allow comparison after applying the same session labels to both systems.
The stronger reported BGE large recall of 92.4% at ten has no matching per-question file in that snapshot.
Its half-error reference is 96.2%, and a comparison against this aggregate has a different denominator.

## LoCoMo results

| Reader or published run | Hit at ten | Fractional recall | Complete coverage |
| --- | ---: | ---: | ---: |
| MemPalace raw | 64.91% | 60.18% | 55.21% |
| MemPalace hybrid | 92.62% | 88.86% | 84.68% |
| Hebb Mind BGE large with reranking | 95.75% | 91.67% | 87.41% |
| Tbrain combined | 97.83% | 94.91% | 91.56% |
| Tbrain deep | 98.08% | 95.45% | 92.16% |

Deep search missed 38 questions versus 84 in the strongest Hebb Mind run.
That clears the half-error threshold of 42 misses on this sample.
The margin above the target was 0.20 percentage points, with a paired 95% interval from -0.71 to 1.21 points.
The interval recomputes both scores and the threshold on 4,000 paired resamples of whole histories.
Ten histories give limited precision, and this does not establish a general twofold reduction.
Fractional recall fell short of the 95.8348% Hebb Mind target and the 96.2% MemPalace BGE reference.
On the two available MemPalace files the point estimates cleared the half-error thresholds for hits and fractional recall.
They missed the hybrid threshold for complete coverage.

Relative to combined scoring, the deeper pass gained 13 hits and lost eight.
It gained eight and lost one on the first six histories, then gained five and lost seven on the other four.
Complete coverage improved from 1,811 to 1,823 questions.
The paired 95% intervals for the changes were -0.15 to 0.71 points for hits, 0.17 to 0.91 for fractional recall and 0.26 to 0.96 for complete coverage.
Of the 38 misses, 30 had support in positions eleven through twenty and eight had none until later.

## Selection and limitations

The first ten candidates use the same two context windows and batches as combined scoring.
A third pass scores up to ten additional citations with two visible messages on either side.
The reader standardizes wide scores across both batches and adds them to the blend scores with weight 0.8.
It keeps the first five combined hits and sorts the rest of the twenty by that new score.
The two batches stay separate because changing the batch composition can change the quantized model's outputs.
Requests confined to the first five skip the third pass.

On the first six histories we screened two weights, one per context size, for ordering the later results.
Each took values from 0 through 0.8 in steps of 0.1, plus 1 and 1.2.
We maximized the sum of the hit rate and fractional recall at ten.
The selected setting used zero weight for narrow excerpts and 0.8 for wide ones, avoiding another narrow scoring pass.
We fixed those weights before evaluating the remaining four histories.
Those histories have appeared in earlier experiments and are not a fresh external sample.

The replays used local PostgreSQL 17 with exact vector search and reused q8 document vectors from the previous runs.
We checked each short page against the longer ranking and retained the complete order, cited sessions and passage identifiers for comparison.
Only permutations within positions six through twenty are stored as new ranking data.
The local checks do not measure generated answers or performance with approximate indexes on a large archive.

## LongMemEval-S transfer

Each indexing setup uses 470 questions with abstentions excluded.
All counts are at ten results and use the same questions before and after.

| Index | Measure | Combined | Deep |
| --- | --- | ---: | ---: |
| All user messages | Any supporting session | 469 | 468 |
| All user messages | Every supporting session | 458 | 460 |
| All user messages | Every supporting message | 267 | 267 |
| Openings | Any supporting session | 467 | 466 |
| Openings | Every supporting session | 453 | 456 |
| Openings | Every supporting message | 268 | 269 |

With all user messages indexed, complete session coverage gained two and lost none.
With openings it gained four and lost one.
Each setup gained one complete result on the reserved split with no loss there.
Each also lost one any-hit question on the development split.
Complete coverage still falls short of the [cleaned retrieval target](../sources.md#other-public-evaluations) of 467 out of 470.
The first five and the set at twenty remained unchanged for every question.

## Local time for ten results

We measured both readers on the same Apple M4 Pro using PostgreSQL 17, q8 models and three extra workers.
Each pair used the same precomputed query vector, a shared loaded scorer and no score or result cache.
We alternated order on every ninth eligible question and discarded the first four pairs.
Times include database access and scoring but exclude startup, query embedding, transport and citation follow-ups.
All timed top tens, including warmups, had to match the full replays.
A timed hit requires at least one supporting session before the deadline.

| Reader | Median ms | p95 ms | Hits by 100 ms | Hits by 150 ms |
| --- | ---: | ---: | ---: | ---: |
| Combined | 52.54 | 61.60 | 213 | 213 |
| Deep | 77.05 | 88.86 | 212 | 212 |

The extra pass added 24.51 ms at the median.
The 216 timed questions included one fewer hit with deep search despite the five additional hits on the complete benchmark.
Prefer combined scoring for a tight deadline or when the first five already contain enough evidence.

## Reproduction

Use the [isolated database setup](../README.md#how-to-run-it), [LoCoMo input](blend.md#reproduction) and the LongMemEval-S file.
Run the timing command on its own.

```sh
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
bench=experiments/memory-bench
node "$bench/locomo.mjs" "$dir/locomo10.json" --deep-blend > "$dir/locomo.jsonl"
node "$bench/episodes.mjs" "$dir/s.json" --all-users --deep-blend > "$dir/expanded.jsonl"
node "$bench/episodes.mjs" "$dir/s.json" --deep-blend > "$dir/opening.jsonl"
node "$bench/locomo.mjs" "$dir/locomo10.json" --time-depth > "$dir/timed.jsonl"
node "$bench/compare-depth.mjs" "$dir/locomo.jsonl" "$dir/expanded.jsonl" "$dir/opening.jsonl" "$dir/timed.jsonl"
```

Run `node experiments/memory-bench/compare-depth.mjs` without arguments for the saved results.
See [MemPalace verification](../sources.md#mempalace-locomo) for the independent file checks.
