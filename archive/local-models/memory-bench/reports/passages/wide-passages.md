# Wide brief passage search

The ordinary [brief reranker](support.md) can only promote messages already in the first ten.
On ten public LoCoMo histories, looking through twenty instead of ten made another 98 complete evidence sets available.
The optional wide reader brought 60 of them into the first ten while displacing seven others.
Keep ordinary brief search when latency matters more than finding extra support.

## Ranking and pagination

Start with the ordinary first ten in their usual batch.
Keep the page length and first two positions fixed.
For neutral questions with a matching full speaker label in the first ten and complete keyword embeddings, score up to ten more eligible messages separately.
Use at most 500 characters per message and the same two-point preference for labels named in the question.
Subtract three points from the second batch.
For positions three through twenty, add five points to the base score when a message shares the first hit's episode and matching speaker label.
Sort by the adjusted score, keeping the earlier order on ties.
The extra preference also applies to broad questions, where it risks favoring one conversation too heavily.
Different people can share a visible name.

Skip the second batch on requests that only return positions one and two.
Do not cache the unfinished order.
A continuation can then score the remaining candidates, even if the caller originally requested ten results and received only two.
Across 1,986 queries, deferring this work yielded the same twenty positions as eager scoring.
Follow the returned offset with all search options unchanged.

## Paired comparison

The [recorded orders](../../results/passages/wide-passages.jsonl) use the ordinary brief reader from `8d9fe46` as the control.
Each measure covers 1,540 answerable questions.
First hit credits any annotated message in position one.
The other measures require every annotated message and use continuation to reach fixed depths.
A first page can end before the requested ten results.

| Measure | Ordinary | Wide | Gained | Lost |
| --- | ---: | ---: | ---: | ---: |
| First hit | 834 | 834 | 0 | 0 |
| Complete at two | 783 | 783 | 0 | 0 |
| Complete at five | 924 | 958 | 39 | 5 |
| Complete first page | 918 | 946 | 35 | 7 |
| Complete at ten | 987 | 1,040 | 60 | 7 |
| Complete at twenty | 1,085 | 1,085 | 0 | 0 |

| Histories | Answerable | Complete first page ordinary / wide | Complete at ten ordinary / wide |
| --- | ---: | ---: | ---: |
| First | 152 | 91 / 98 | 98 / 104 |
| Two through six | 733 | 440 / 451 | 469 / 490 |
| Last four | 655 | 387 / 397 | 420 / 446 |

The first history overlaps the public probe sample.
We explored different penalties, speaker preferences and protected positions using these histories and inspected outcomes across the groups.
This makes the results exploratory.
An unseen collection is needed to estimate generalization.

Across all 1,986 questions, including 446 adversarial ones, the median first page went from 151 to 150 estimated tokens and the mean from 266 to 261.
Reading through ten took 576 tokens on average with wide search, down from 597.
Reading through twenty took 1,186 with either reader.
These counts estimate newline-joined citation text and exclude metadata.

## Public replay

The [120 independent calls](../../results/passages/wide-passage-probes.jsonl) reproduced the corresponding first pages.
Of 92 answerable questions, 71 had some annotated evidence and 62 had complete evidence, up from 68 and 57 respectively.
The median stayed at 182 estimated tokens against a target of 106.
Mean context fell from 313 to 310.

| Warm first page | Median ms | p95 ms | Complete within 22.15 ms |
| --- | ---: | ---: | ---: |
| Ordinary brief reranking | 19.9 | 22.5 | 54 |
| Wide with deferred scoring | 23.9 | 34.2 | 33 |
| Target | 19.15 | 22.15 | |

An exploratory run scoring the second batch eagerly took 31.7 ms at the median and 38.4 ms at p95.
The first page ended at two results on 54 of the 120 requests.
The runs used PostgreSQL 17 with exact search on an M4 Pro, resident q8 models, six embedding threads, three extra scoring workers and fresh query inference.
Timings come from separate runs and exclude startup, transport and continuation.
They cannot isolate the cost of the ranking change or establish a lead over another product.
Retrieval coverage does not measure generated answers or adversarial refusals.

## Reproduce

Use checkout `f2975c6` for the historical live comparison below.
For the current reader see [short replies](short-replies.md).

Run `node experiments/memory-bench/compare-wide-passages.mjs` for the checked-in results.
For a live replay, follow the [probe setup](../public-benchmarks/probes.md#reproduce) with the pinned files and a disposable loopback database.
Run these commands separately.

```sh
export EMBEDDING_DTYPE=q8 EMBEDDING_THREADS=6 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/probe-bench.mjs "$dir/locomo10.json" "$dir/probes.jsonl" --wide > "$dir/wide-probes.jsonl"
node experiments/memory-bench/named.mjs "$dir/locomo10.json" --wide > "$dir/wide.jsonl"
node experiments/memory-bench/compare-wide-passages.mjs "$dir/wide.jsonl" "$dir/wide-probes.jsonl"
```
