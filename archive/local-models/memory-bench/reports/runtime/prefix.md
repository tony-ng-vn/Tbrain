# Repeating a first result or narrowing a deep search

To reproduce this historical result, run the reader at `063f983`.
See [repeated matches](../conversation-ranking/repeated.md) for the current order.

A local client with a ranking cache can reuse the first result even when contextual scoring stopped as soon as it knew the winner.
A client can also ask for up to the first five results after a longer deep search.
Both changes avoid ranking the same conversations again on an unchanged database snapshot.

## Follow-up latency on LoCoMo

Times are in milliseconds for the second request.
Each row has 216 paired questions after warmup.
Speedup divides the two medians.

| Requests | v0.116.0 median / p95 | v0.116.1 median / p95 | Speedup | Pairs at least twice as fast | Database rankings avoided |
| --- | ---: | ---: | ---: | ---: | ---: |
| One, then one | 7.56 / 12.45 | 0.95 / 1.10 | 7.96x | 142 | 142 |
| Ten, then five | 8.60 / 12.88 | 0.99 / 1.11 | 8.69x | 216 | 216 |

The previous reader could already reuse a fully scored first result on the other 74 questions.
Every initial response and follow-up matched across versions, including citation text, attribution and continuation offsets.
The saved session IDs also matched the [full deep replay](../conversation-ranking/depth.md).
These measurements exclude the initial search, query embedding, model startup and transport.
They do not establish a speedup on fresh questions or a lead over other systems.

## Paging and visibility

An early winner saves two IDs for repeat reads.
Since v0.119.2 the reader can also keep [candidates for expansion](expansion.md) separately.
The second ID only proves another result exists.
Its rank is unknown, so the reader computes a full order before returning any later position.
A deep ranking keeps the first five results fixed, so the sixth ID can serve as lookahead for that prefix.
Deep and ordinary rankings retain separate entries for pages beyond the prefix.
The reader still checks the database stamp and rereads the requested IDs, text and attribution.
A stale snapshot or missing ID forces a fresh search.
Writes can limit reuse, and saving winners can evict other entries from the 128-entry cache.

## Protocol

Compare against commit `3e09c24` using local PostgreSQL 17, exact vector search, q8 models and three additional scoring workers.
Use every ninth eligible question in corpus order across all ten histories, starting at position zero.
Alternate which reader runs first and check the first four questions before excluding them from timings.
Use a fresh ranking cache per sequence on the same read-only repeatable-read snapshot.
Both readers use the same precomputed query vector and their own resident model score caches.
The recorded run reused saved document vectors during setup outside timing.

Run `node experiments/memory-bench/compare-prefix.mjs` to check the stored pairs.
For a new run, follow the [database and corpus setup](../README.md#how-to-run-it) and set `previous` to a checkout of the control with dependencies installed.

```sh
bench=experiments/memory-bench
EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3 node "$bench/time-prefix.mjs" "$dir/locomo10.json" "$previous" > "$dir/prefix.jsonl"
node "$bench/compare-prefix.mjs" "$dir/prefix.jsonl"
```

## Rejected ranking experiment

In a separate offline experiment, we tried a second excerpt around the nearest vector match when it fell outside the cited turn's two neighbors on either side.
We used the strongest of the two wide model scores, standardized across candidates, with weight 0.5 alongside 0.3 for the original standardized wide score.
The first five results stayed fixed.

On the first six histories, 14 questions gained supporting sessions at ten and eight lost some.
Complete coverage rose from 1,060 to 1,067 out of 1,154.
On the other four histories, six gained and seven lost support.
Complete coverage stayed at 763 of 824, and average fractional recall fell by 0.04 percentage points.
These histories have been used in earlier experiments.
The extra inference did not consistently improve retrieval, so the shipped order stays unchanged.
