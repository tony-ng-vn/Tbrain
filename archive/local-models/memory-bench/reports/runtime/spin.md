# Idle CPU time between local models

A local search can move from the question embedding to PostgreSQL and then to four ranking batches.
Threads waiting for one model can still be using CPU when another needs it.
We set the ONNX Runtime intra-operation spin duration to 100 microseconds for multithreaded q8 sessions.
The same setting applies to the local scorer and its optional workers.
The embedding default stays at two threads.
Single-thread and fp32 embedding sessions retain their prior options.

## Measurement

We repeated the [120-question replay](../public-benchmarks/probes.md) with [brief reranking](../passages/brief-rerank.md) on an Apple M4 Pro, PostgreSQL 17, exact vector search, q8 weights and three extra ranking workers.
Each run used a fresh process, warm models and fresh query inference without a ranking cache.
The four search modes rotated within each question.
All runs used the same fixture code for the 419 documents.
Only the inference modules used during search and the embedding thread count varied.
We ran the four settings in one order and then in reverse.
The two runs share questions and hardware.

| Embedding threads | Version | Brief median (ms) | Brief p95 (ms) | Timely |
| --- | --- | --- | --- | --- |
| 2 | Before | 22.0 / 22.3 | 25.0 / 26.2 | 39 / 35 |
| 2 | After | 21.8 / 21.9 | 24.8 / 24.9 | 41 / 41 |
| 6 | Before | 24.0 / 23.7 | 28.1 / 26.9 | 14 / 15 |
| 6 | After | 19.6 / 19.6 | 23.1 / 22.3 | 53 / 55 |

Each pair shows the forward and reverse runs.
The six-thread reader still missed the 19.15 ms median and 22.15 ms p95 targets in both runs.
The two-thread difference was small, and some other modes had slightly slower tails.
Every brief run returned some annotated evidence for 68 questions and all annotated evidence for 57.
Median estimated context stayed at 182 tokens against a target of 106.

Timely counts questions that returned every annotated turn within 22.15 ms.
The denominator is 92 answerable questions.
All 120 searches per mode count toward latency and context size.
We kept the [per-question times](../../results/runtime/spin.jsonl) only after matching the ordered citation IDs and character totals to the earlier replay for each mode.
Each row holds the question index followed by eight timing arrays in execution order.
The columns within each array are passages, reranked brief, blend and deep in milliseconds.

This test excludes model startup, transport, indexing and answer generation.
It does not measure factual correctness or refusals.
The six-thread setting also changes indexing parallelism and can increase CPU use.
A faster warm search here does not predict performance under concurrent load or on other hardware.

In a separate [ten-history replay](../passages/brief-rerank.md#reproduce) with six embedding threads, all 1,986 first-page sizes and full permutations matched the previous release byte for byte.

## Model work across ten histories

For the CPU test, use the first 12 questions of each history with successive groups of ten messages, regardless of relevance.
Run a fresh embedding and a contextual scoring pass on each group.
Measure document embedding separately in batches of two using the first two messages from each group.
Warm each path before timing.
The process CPU totals include all local worker threads and can exceed elapsed time.
This workload measures inference cost independently of SQL and retrieval quality.

| Embedding threads | Version | Query and ranking CPU (ms) | Document CPU (ms) |
| --- | --- | --- | --- |
| 2 | Before | 14,466 / 14,375 | 8,390 / 8,371 |
| 2 | After | 9,477 / 9,481 | 8,335 / 8,301 |
| 6 | Before | 22,812 / 22,400 | 14,217 / 14,134 |
| 6 | After | 11,323 / 11,194 | 13,760 / 13,855 |

All runs produced the same SHA-256 digest of serialized query vectors, ranking scores and document vectors.
The document trial uses short passages and cannot establish a long-document indexing gain.

## Reproduce

Run `node experiments/memory-bench/compare-spin.mjs` to read the stored times.
For the original live measurement, check out `5262d16` and use the pinned inputs and disposable local database in the [probe instructions](../public-benchmarks/probes.md#reproduce).
Run from the repository root with `dir` pointing to the input files.
Use a temporary copy of the runner for the previous model modules so both versions share the current fixture and reader.

```sh
set -eu
bench=experiments/memory-bench
tmp=$(mktemp -d)
git archive 9b451fe scripts/lib | tar -x -C "$tmp"
ln -s "$PWD/node_modules" "$tmp/node_modules"
sed -e "s|../../scripts/lib/embeddings.mjs|$tmp/scripts/lib/embeddings.mjs|" \
  -e "s|../../scripts/lib/archive-rerank.mjs|$tmp/scripts/lib/archive-rerank.mjs|" \
  -e "s|\"../../|\"$PWD/|g" -e "s|\"\\./|\"$PWD/$bench/|g" \
  "$bench/probe-bench.mjs" > "$tmp/before.mjs"
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
set --
for run in before-2 after-6 after-2 before-6 before-6 after-2 after-6 before-2; do
  runner="$bench/probe-bench.mjs"
  case "$run" in before-*) runner="$tmp/before.mjs" ;; esac
  file="$tmp/$#-$run.jsonl"
  EMBEDDING_THREADS="${run#*-}" node "$runner" "$dir/locomo10.json" "$dir/probes.jsonl" --rerank > "$file"
  set -- "$@" "$file"
done
node "$bench/compare-spin.mjs" "$@" > "$tmp/spin.jsonl"
```

For a separate CPU check using the same input and temporary module directory, run the following after the replay.
The script reports process CPU milliseconds across threads, elapsed milliseconds and a digest of the model outputs.
Compare digests before comparing costs.

```sh
for threads in 2 6; do
  for root in "$tmp" .; do
    EMBEDDING_THREADS="$threads" node "$bench/time-spin.mjs" "$dir/locomo10.json" "$root"
  done
done
for threads in 6 2; do
  for root in . "$tmp"; do
    EMBEDDING_THREADS="$threads" node "$bench/time-spin.mjs" "$dir/locomo10.json" "$root"
  done
done
```
