# Overlapping pages of the same search

To reproduce this historical result, run the reader at `3a8b995`.
See [repeated matches](../conversation-ranking/repeated.md) for the current order.

A local caller can issue several pages of a deep search before the first page finishes.
Each request reads its own database rows.
Identical model inputs can share pending work inside one process while the entry remains cached.
This saves little for a single request or unrelated searches.

## Time to receive all twenty positions

The table shows milliseconds before and after sharing, compared with e918de8.
Speedup divides the two medians.
Each row has 82 paired questions.

| Extra workers | Requests | Median before | Median after | Speedup | p95 before | p95 after | Pairs at least 2x faster |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 (default) | 1 x 20 | 220.97 | 220.90 | 1.00x | 253.60 | 252.06 | 0 |
| 0 | 2 x 10 | 426.89 | 221.75 | 1.93x | 483.00 | 252.46 | 0 |
| 0 | 4 x 5 | 777.72 | 224.30 | 3.47x | 878.97 | 255.48 | 82 |
| 3 | 1 x 20 | 86.49 | 86.38 | 1.00x | 99.69 | 99.65 | 0 |
| 3 | 2 x 10 | 278.07 | 86.60 | 3.21x | 324.94 | 99.16 | 82 |
| 3 | 4 x 5 | 544.35 | 89.31 | 6.10x | 638.03 | 103.75 | 82 |

With four pages the default scorer went from 902 passes to 246 and the worker configuration went from 753 to 246.
Both went from 328 query embeddings to 82.
When workers are busy, overlapping calls can fall back to local inference, so latency need not scale in proportion to pass count.
These measurements exclude startup and transport and say nothing about competitor speed or throughput across different queries.

## Protocol

Use every 23rd eligible LoCoMo question in corpus order across all ten histories, starting at position zero.
Discard the first four of 86 groups for warmup after checking them.
Rotate page counts and alternate which version runs first.
Use separate local PostgreSQL connections with a shared resident q8 model, fresh query and score caches per group and no ranking cache.
The timed region runs from issuing the searches to settlement of every page.
The recorded runs reused fixed document vectors during fixture setup outside timing.
Compare whole responses across versions and joined hits across page widths, then check the saved session positions against the full deep ranking offline.

Two alternative shortcuts failed quality checks.
On the first six histories, a single shorter scoring pass lost 24 first hits at 64 tokens and 15 at 96 tokens.
Giving extra weight to nearby matching terms gained five complete hits on those histories but lost four on the remaining four histories.
Neither change is enabled.

## Reproduction

Run `node experiments/memory-bench/compare-pages.mjs` for both stored measurements.
Follow the [database and corpus setup](../README.md#how-to-run-it) and point previous at a checkout of e918de8 with its dependencies installed.
Run from the repository root.

```sh
for workers in 0 3; do
  EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS="$workers" node experiments/memory-bench/time-pages.mjs "$dir/locomo10.json" "$previous" > "$dir/pages-$workers.jsonl"
  node experiments/memory-bench/compare-pages.mjs "$dir/pages-$workers.jsonl"
done
```
