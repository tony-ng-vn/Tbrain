# Compact keyword indexing

The [original optional index](keyword.md) stores every word in a passage if even one word repeats.
A single-word search only needs all lexemes for low IDs.
For higher IDs it needs lexemes that repeat or have above-default weight.
The v0.137.0 compact alternative stores just those keys in a PostgreSQL expression index.
It still ranks on original positions, applies the same visibility checks and requires the same proof before skipping the full search.
The function contains no archive reads.
The [operator instructions](../../docs/tbrain.md#compact-alternative-for-longer-conversations) cover activation and rollback.

## Second public sample

On December 17, 2026 we compared the two index choices on 20,786 public passages from the next 2,000 session IDs in the cleaned LongMemEval-S file.
The first 2,000 IDs informed development.
The two readers used the same PostgreSQL 17 connection with both indexes present.
We compared v0.136.0 at e6b2f4f with compact mode on the same 20 words in each mode, alternating execution order.
All 60 pages matched, including IDs and order, and all 600 citation reads matched on ID, text and role.

| Measure | Standard optional | Compact optional |
| --- | ---: | ---: |
| Index bytes | 7,127,040 | 2,940,928 |
| Build ms | 349.17 in first trial, 369.03 in final | 435.94 in first trial, 464.34 in final |
| Median literal ms | 2.27 | 1.38 |
| Median messages ms | 5.31 | 4.72 |
| Median episodes ms | 5.28 | 5.03 |

The [recorded run](data/compact-keyword-public.jsonl) saved 58.7% of the optional index at a 25.8% higher build time.
The base full-text index still occupied 10,559,488 bytes.
Installing both options cannot reclaim storage.
The standard index was built first.
Timings include the first capability check and omit citation readback, external transport and model costs.
Steady-state write overhead remains unmeasured.

## Ten million short passages

Both optional indexes occupied 60,399,616 bytes on this fixture, where few words repeat.
The [paired replay](data/compact-keyword-scale.jsonl) compared 180 pages and reopened 1,260 citations.
Every result matched and each of the nine workloads had identical median heap visits.
On the 10,000-match topics, message medians rose from 3.57 to 3.71 ms, episodes fell from 3.66 to 3.44 ms and literal fell from 1.49 to 1.32 ms.
Database and OS caches were not reset.

The first attempt let PostgreSQL launch workers for the compact expression even on one-hit lookups.
Median message time rose from 1.56 to 4.09 ms and collecting planner statistics did not remove the parallel plan.
Restricting the function to the leader avoided the worker startup cost.
The repeat measured 0.88 and 0.90 ms, respectively.
A separate trial using both the original and compact match predicates unnecessarily read two indexes.
Only the compact vector now selects early candidates.

These measurements compare local implementations.
The [memsystem-pi storage test](https://github.com/neruok/memsystem-pi/blob/main/docs/retrieval-evaluation.md#longmemeval-scale-check) reports 157,666,515 bytes for 200,000 clustered vectors on a different corpus representation.
It does not measure incremental keyword index size.
We count no external win here.

## Reproduce

Use a checkout of e6b2f4f with dependencies available as the control.
Follow the [isolated setup](README.md#how-to-run-it) for the public file.
For this paired experiment only, build both optional indexes on the [disposable scale fixture](keyword.md#reproduce) with both URLs pointing to that local database.

```sh
TBRAIN_COMPACT_KEYWORDS=1 node experiments/memory-bench/keyword-public.mjs "$dir/s.json" "$control"
BRAIN_SCHEMA=brain_dev npm run search:keyword-index
BRAIN_SCHEMA=brain_dev npm run search:compact-keyword-index
TBRAIN_COMPACT_KEYWORDS=1 node experiments/memory-bench/keyword-scale.mjs "$socket" "$port" "$control"
```
