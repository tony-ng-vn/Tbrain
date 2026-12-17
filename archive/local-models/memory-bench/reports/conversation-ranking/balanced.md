# Faster contextual search

On 216 warm LoCoMo searches with three extra workers, the new batches returned a relevant conversation first within 50 ms on 173 questions, up from 134.
All 39 additional hits came from returning the same first result sooner.
With serial scoring only seven correct results arrived within that deadline.

## Local timing

Each row uses the same 216 questions and ten results per search.
The times in milliseconds use nearest-rank percentiles.
A timed hit requires a supporting conversation at rank one within the deadline.

| Extra workers | Contextual reader | Median | p95 | p99 | Hits by 50 ms | Hits by 100 ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 0 | v0.106.0 | 75.35 | 88.76 | 94.42 | 0 | 173 |
| 0 | v0.107.0 | 63.82 | 76.21 | 83.60 | 7 | 173 |
| 3 | v0.106.0 | 46.46 | 53.09 | 57.74 | 134 | 173 |
| 3 | v0.107.0 | 26.62 | 33.97 | 37.99 | 173 | 173 |

The median speedup was 1.18x in serial and 1.75x with three workers.
The new reader was faster on 215 serial pairs and all 216 parallel pairs.
Across versions, 45 measured questions changed order below first place.
Within each version, serial and parallel returned identical top tens for all 220 pairs including warmups.

We ran each worker setting separately on an Apple M4 Pro with local PostgreSQL 17 and q8 models.
We sampled every ninth eligible question, alternated which version ran first and removed the first four pairs.
Each timed call included database access and scoring with a precomputed query vector.
It excluded query embedding, transport, model startup and follow-up citation reads.
The reader used no result cache.
The deadlines are illustrative and this comparison measures two versions of Tbrain on one machine.

## Ranking quality

The two versions put a supporting conversation first on 1,564 of 1,978 LoCoMo questions.
One question gained a correct first result and another lost one, both in the last four histories.
Each percentage below uses the same eligible questions.
Intervals show the change in percentage points over 4,000 paired resamples of entire histories.

| LoCoMo metric | v0.106.0 | v0.107.0 | Paired 95% interval | Half-error target |
| --- | ---: | ---: | ---: | ---: |
| Hit at one | 79.07 | 79.07 | -0.15 to 0.15 | 87.60 |
| Recall at three | 86.56 | 86.63 | 0.00 to 0.16 | 92.30 |
| Recall at five | 90.30 | 90.23 | -0.28 to 0.13 | 94.70 |
| Reciprocal rank | 86.00 | 86.01 | -0.07 to 0.08 | 91.75 |
| nDCG at five | 85.09 | 85.05 | -0.15 to 0.07 | 91.45 |

None of the intervals excludes zero and the ten histories provide limited statistical power.
The targets halve the remaining error in the [published session retrieval comparison](https://arxiv.org/html/2606.04194v1#S7).
We did not rerun the external system.
[D-ACR](../sources.md#d-acr-dialogue-retrieval) uses different evidence units and eligibility.

On 470 cleaned LongMemEval-S questions the number with a supporting conversation first stayed at 439 for opening messages and 440 for all user messages.
The number with an exact supporting message first rose from 327 to 328 on both indexes.
With openings, the first five results contained all supporting conversations on 442 questions, down from 443 after one loss on the reserved split.
With all user messages, complete coverage at five stayed at 443.
Complete coverage at ten held at 453 and 458 respectively.
For coverage across several conversations, the [existing blend reranker](contextual.md#transfer-to-longmemeval-s) still has the advantage at five.

The live runs used exact vector search and reused the same q8 document embeddings as the earlier replays.
They checked 19,780 LoCoMo and 115,803 LongMemEval-S citation reads.
They also verified that short pages preserve the ordering of longer pages.
The stored permutations cover only the first ten results and must leave the entire suffix intact.

## Batch selection

[Contextual search](contextual.md) scores up to ten excerpts.
The old batches of five padded each input to the longest token sequence in its group and used only two model sessions.
Sorting by character count approximates token length without tokenizing twice.
The four longest excerpts go into two pairs and the rest into groups of three.
The reader restores the original positions before applying the same weight of 0.7 and breaking ties.
A separate score cache keeps the new quantized scores apart from ordinary reranking.
Changing the worker count leaves the groups intact.
Extra workers use more CPU threads and memory, so serial remains the default.

On the first six LoCoMo histories we screened three ways to group ten excerpts and four weights (0.5, 0.7, 0.9 and 1.1).
The two unsorted layouts used sizes 3/3/3/1 and 3/3/2/2.
With three extra workers, their median scoring times were 23.75 and 22.90 ms respectively, versus 18.08 ms with length grouping.
These exploratory times exclude database access.
At the existing weight both unsorted layouts lost one correct first hit and the sorted layout preserved all 923.
We selected the sorted groups and kept the original weight before replaying the final four histories and LongMemEval-S.
Those histories have appeared in earlier experiments.

## Reproduction

Run the stored comparisons and check the orders from the repository root.

```sh
node experiments/memory-bench/compare-contextual.mjs --balanced
node --test tests/memory-bench.test.mjs
```

Use the [disposable test database](../README.md#how-to-run-it), [pinned LoCoMo input](blend.md#reproduction) and the LongMemEval-S input.
Set `previous` to a separate checkout at `1181b5f` with dependencies installed.
Run each timing command alone.
The stored timing files contain only question positions, conversation numbers and elapsed times.

```sh
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
bench=experiments/memory-bench
node "$bench/locomo.mjs" "$dir/locomo10.json" --contextual > "$dir/locomo.jsonl"
node "$bench/episodes.mjs" "$dir/s.json" --contextual --all-users > "$dir/expanded.jsonl"
node "$bench/episodes.mjs" "$dir/s.json" --contextual > "$dir/opening.jsonl"
for workers in 0 3; do
  TBRAIN_RERANK_WORKERS=$workers node "$bench/locomo.mjs" "$dir/locomo10.json" --time-contextual "$previous" > "$dir/pairs-$workers.jsonl"
done
node "$bench/compare-contextual.mjs" --balanced "$dir/locomo.jsonl" "$dir/expanded.jsonl" "$dir/opening.jsonl" "$dir/pairs-0.jsonl" "$dir/pairs-3.jsonl"
```
