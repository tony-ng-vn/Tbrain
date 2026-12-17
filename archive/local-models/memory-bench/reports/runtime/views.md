# Sharing two local workers across context windows

A deep blend search can score wide and narrow excerpts of the same ten messages, then wide excerpts of up to ten more.
Four batches per full window do not divide evenly among the main model and two extra workers.
Waiting at each window boundary can leave two sessions idle.

With `TBRAIN_RERANK_WORKERS=2`, a free session takes the largest remaining batch across the windows the request needs.
We estimate work from group size and text length.
Each group still pads and scores exactly the same passages together because changing batch membership can change quantized results.
The cache still keys each window separately and shares outstanding work for identical requests.
A first-result request can skip entire windows and keeps its sequential decision.
The default remains serial.
This change adds no sessions and sends no data off the machine.

## Public histories

Each row is one process with 216 timed pairs after four warmups.
Times are milliseconds for v0.120.0 and v0.120.1 in that order.
Both readers found at least one supporting conversation on 213 of the 216 timed questions.
The last two columns count those hits by a deadline.

| Order | Median | p95 | Faster pairs | Hits by 100 ms | Hits by 150 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Alternating | 106.82 / 101.32 | 120.78 / 120.51 | 170 | 57 / 95 | 213 / 213 |
| Reversed | 106.44 / 100.80 | 118.41 / 116.46 | 182 | 55 / 102 | 213 / 213 |

Use every ninth eligible question in [the LoCoMo comparison](../conversation-ranking/repeated.md), swapping which reader runs first on each pair and reversing the order on the second pass.
Each pass checked all 220 full responses for equality, including citations, excerpts and offsets.
The checker also compares both top tens to the stored ranking.
The passes share questions and are not independent samples.
The timer includes local PostgreSQL 17 retrieval with exact vectors, scoring and page assembly.
Both readers use the same resident q8 model, two extra workers, precomputed question vector and no result or score cache.
Startup, question embedding, readback, transport and answer generation are outside the timer.

## Trials and limits

On an earlier two-worker run the median improved from 108.20 to 103.65 ms, but p95 rose from 143.91 to 157.60 ms.
Preparing all remaining tensors during the first batches also raised p95, from 146.99 to 151.41 ms.
That trial used more temporary tensors and was discarded.
The shared machine and sequential requests limit any claim about tail latency or concurrent load.

Three extra workers already fit all four batches of a full window.
Sharing work across windows there raised median latency from 82.54 to 87.83 ms and cut hits by 100 ms from 194 to 171.
Preparing tensors early raised the median from 86.90 to 92.28 ms.
Keeping the windows in order while letting free workers cross the boundary raised it from 86.71 to 89.93 ms.
We kept the existing three-worker schedule.
It remains faster in these trials than using two extra workers.

We checked the [Hebb Mind BGE reranking report](https://github.com/afx-team/hebb-mind/blob/main/eval/reports/locomo/matrix/bge-large__rerank/locomo/v4/run-1/locomo.json) again on 2026-12-17.
Its SHA-256 still matched [the pinned result](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/hebb.jsonl).
Their retrieval timing uses four concurrent requests and different hardware.
Neither that report nor the [brief search targets](../public-benchmarks/probes.md) provides a matched external latency comparison for deep search.

## Ten million synthetic passages

Both readers returned identical responses on all 96 pairs of five-result pages and expansions to twenty.
Every expanded digest matched the stored scale reference.
Exclude the first two queries per family and round from timing, leaving 28 pairs per family.

| Family | Total median ms | Total p95 ms | Faster pairs |
| --- | ---: | ---: | ---: |
| Case | 57.80 / 60.29 | 129.19 / 134.34 | 14 |
| Topic | 75.77 / 77.71 | 274.52 / 371.23 | 14 |
| Ceramic | 311.42 / 310.15 | 363.94 / 363.83 | 12 |

The second reader was faster on the initial request for all 56 case and topic pairs, whichever reader ran first.
The two slowest new topic requests spent 373.0 and 348.4 ms on the first page when the new reader ran first.
Their follow-ups took 22.4 and 22.8 ms.
The first visit can pay more storage cost.
Only 40 of the 84 pairs were faster overall, so this run shows no general scale speedup.

## Reproduction

Use the [isolated PostgreSQL setup](../README.md#how-to-run-it), [public input](../conversation-ranking/blend.md#reproduction) and [scale fixture](expansion.md).
Set `previous` to a checkout of `48b6c10` with the same dependencies.
The recorded public runs reused the same q8 document vectors as the preceding experiment.
Run each timing command without other benchmarks.

```sh
bench=experiments/memory-bench
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=2 EMBEDDING_THREADS=6
for n in 0 1; do
  TBRAIN_BENCH_IDENTICAL=1 TBRAIN_BENCH_REVERSE=$n node "$bench/locomo.mjs" "$dir/locomo10.json" --time-depth "$previous" > "$dir/views-$n.jsonl"
done
node "$bench/compare-views.mjs" "$dir/views-0.jsonl" "$dir/views-1.jsonl"
node "$bench/time-prefix.mjs" "$socket" "$previous" --scale "$port" > "$dir/views-scale.jsonl"
node "$bench/compare-prefix.mjs" "$dir/views-scale.jsonl" --repeated
```

For stored results set `dir=experiments/memory-bench/data` and run just the two comparison commands.
