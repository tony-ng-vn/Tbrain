# Reusing keyword ranking work within a search

Across 1,978 LoCoMo questions, v0.91.1 reduced median blend search time from 17.30 to 7.59 ms with stored embeddings.
The p95 fell from 26.25 to 11.37 ms.
Those are 2.28x and 2.31x speedups over v0.91.0 on this local retrieval workload.
Both versions returned identical first pages.

The complete [retrieval replays](../conversation-ranking/adjacent.md) matched v0.91.0 byte for byte on all 1,978 LoCoMo questions and both indexes for 470 LongMemEval-S questions.
That includes the reranked LongMemEval orders.
The LoCoMo reader still retrieved a relevant conversation first 1,510 times.
The LongMemEval reader with all user turns indexed and MiniLM still covered every required conversation at ten on 467 questions.

## LoCoMo first page

Times are milliseconds.
The [second run](../../results/runtime/reuse-fresh.jsonl) regenerated embeddings outside each timed call.
It checked equality of the full responses again.
The same questions and split were used twice.
The second median speedup was 2.35x, while the p95 speedup was 1.86x.
Both runs exceeded 2x on the median.
Only the first exceeded 2x on p95.

| Run and execution order | Pairs | v0.91.0 median / p95 | v0.91.1 median / p95 | Faster |
| --- | ---: | ---: | ---: | ---: |
| Stored, overall | 1,978 | 17.30 / 26.25 | 7.59 / 11.37 | 1,978 |
| Stored, previous first | 989 | 17.38 / 26.51 | 7.64 / 11.49 | 989 |
| Stored, current first | 989 | 17.29 / 25.62 | 7.56 / 11.27 | 989 |
| Fresh, overall | 1,978 | 20.36 / 55.50 | 8.67 / 29.91 | 1,971 |
| Fresh, previous first | 989 | 20.97 / 55.70 | 8.46 / 29.66 | 989 |
| Fresh, current first | 989 | 20.04 / 55.02 | 8.84 / 30.08 | 982 |

## Ten million synthetic passages

All 192 pairs returned twenty different conversations per page with identical responses between versions.
The table excludes warmups and reports milliseconds.
The final column counts paired requests where v0.91.1 finished sooner.

| Mode and query | Pairs | v0.91.0 median / p95 | v0.91.1 median / p95 | Faster |
| --- | ---: | ---: | ---: | ---: |
| Blend, trackN caseN | 28 | 26.73 / 133.06 | 14.63 / 64.87 | 20 |
| Blend, trackN topicN | 28 | 48.40 / 230.73 | 40.11 / 309.36 | 23 |
| Blend, trackN ceramic | 28 | 243.64 / 275.46 | 244.60 / 272.01 | 13 |
| Episodes, trackN caseN | 28 | 7.80 / 9.48 | 5.40 / 6.71 | 28 |
| Wide hybrid, trackN caseN | 28 | 15.42 / 21.96 | 13.56 / 20.38 | 14 |
| Blend, trackN caseN, user only | 28 | 16.52 / 24.31 | 12.51 / 13.09 | 28 |

The episodes and role-filtered queries improved in every measured pair.
The wide hybrid comparison split evenly.
The median on the broad ceramic query increased by 0.96 ms.
The topic query's p95 increased by 78.63 ms even as the median fell.
Each run shares cache state with earlier requests, so compare versions within each row.
The numbers from the [earlier study](../conversation-ranking/adjacent.md#local-cost) used a different request sequence.

The [second scale run](../../results/runtime/reuse-repeat.jsonl) checked the same response digests again.
The database had already served the first scale run, so cache conditions could differ.

| Repeat family | Pairs | v0.91.0 median / p95 | v0.91.1 median / p95 | Faster |
| --- | ---: | ---: | ---: | ---: |
| case | 28 | 24.92 / 139.99 | 13.86 / 64.86 | 21 |
| topic | 28 | 47.51 / 228.44 | 39.03 / 306.01 | 23 |
| ceramic | 28 | 239.43 / 271.34 | 240.05 / 269.31 | 13 |
| episodes | 28 | 7.73 / 9.01 | 5.15 / 6.54 | 28 |
| wide | 28 | 14.86 / 21.68 | 12.88 / 19.33 | 14 |
| role | 28 | 15.11 / 24.55 | 11.76 / 13.11 | 28 |

The topic p95 increase recurred.
Both times the new reader won all 14 measured topic pairs when it ran second and nine of 14 when it ran first.
Its two slowest topic searches occurred in the first round at iterations 7 and 13 in each run.
Execution order and the particular query are confounded on the first access.
These samples cannot separate the effects of cache state and the wider sort rows.

## Why the work changed

On the synthetic archive, PostgreSQL 17 estimated one row for a forty-conversation shortlist.
For the query `track3 case3`, the old plan fetched the same 512 keyword candidates again by primary key.
It computed rarity for 612 conversation and term combinations and ran the single-passage JSON expansion 820 times.
This was visible in the loop counts from `EXPLAIN (ANALYZE, BUFFERS)`.

The new plan carries the search vector, speaker and conversation ID through the keyword sort.
When checking proximity, it also carries passage offsets.
It still looks up text and attribution for the requested page.
This removes the second batch of 512 fetches at the cost of wider sort rows.
A sort that spills to disk, especially under a role filter or with long documents, could lose that advantage.

Rarity depends on the normalized term and the number of conversations containing it.
The existing count table already has one row per term per conversation, regardless of passage count.
The query computes two logarithms in this example and reuses the results with all 612 mention counts.
It keeps the same numeric arithmetic and maximum weight for words normalized to the same term.

The original wide ranking and each shortlisted conversation's coverage are materialized once within the statement.
Filtering against the forty eligible keyword IDs before aggregating the terms also avoids a large intermediate join.
The same query now runs the JSON expansion forty times.
Query plans and loop counts can vary with database version and statistics.
These intermediates last for one statement.

The first LoCoMo question also showed repeated work.
The plan expanded single-passage scores 3,476 times and adjacent pairs 2,545 times.
The new plan did so 346 and 257 times respectively.

## Comparison design

We compared the reader in commit `c9ece20` with the updated reader on a single local PostgreSQL 17 connection for each study.
We timed the archive search function with no result cache and no reranking, alternating which reader ran first.
Each request asked for twenty results.
Both versions received the same precomputed q8 Nomic query vector when needed.
Times exclude embedding inference, transport to a client and citation readback.
Percentiles use the nearest rank.

The [scale pairs](../../results/runtime/reuse-times.jsonl) used the [ten-million-passage fixture](scale.md) with 64 MB work memory.
The archive has short passages and a partial vector index.
For each of sixteen iterations i beginning at zero, use N = 3 + 17i.
The first three families pair trackN with caseN, topicN or ceramic in blend mode.
The last three repeat the case query in episodes mode, wide hybrid mode and blend with a user role filter.
The second round reverses execution order for every pair.
Each family excludes the first two warmup pairs per round.
The two readers shared database and operating system caches.
A slow first access can dominate p95 in a sample of 28 measured pairs.

The [conversation pairs](../../results/runtime/reuse-locomo.jsonl) used all 1,978 [LoCoMo questions](../conversation-ranking/blend.md#study-design) once in dataset order, including the first request.
We reused stored document and query embeddings, isolated each history in its own transaction and timed the first page in blend mode.
We compared the full response and checked the first twenty session IDs against the previous release's ranking.
The separate quality replay regenerated LoCoMo embeddings and checked all pages.
These measurements do not establish production latency or a speed advantage over other systems.

## Reproduction

Run `node experiments/memory-bench/compare-reuse.mjs` to check and summarize the timing files.
The scale runner requires a checkout of v0.91.0 with dependencies and the local synthetic archive in the database named `tbrain_ten_million`.
It requires a Unix socket, uses a read-only session and verifies the fixture size.
For the full quality comparison use the [adjacent reader replay commands](../conversation-ranking/adjacent.md#reproduction) with the unchanged reference orders.

```sh
EMBEDDING_DTYPE=q8 node experiments/memory-bench/locomo.mjs "$dir/locomo10.json" --time-against "$previous" > "$dir/conversation-pairs.jsonl"
EMBEDDING_DTYPE=q8 node experiments/memory-bench/compare-reuse.mjs "$previous" "$socket" "$port" > "$dir/scale-pairs.jsonl"
```

Each scale row records the version that ran first (0 for previous, 1 for current), both durations in version order and a single SHA-256 digest after checking equality.
The report also verifies matching digests across both rounds.
Conversation rows identify the question by the same positions as the [original replay](../../results/public-benchmarks/locomo.jsonl).
The previous version ran first on even-numbered rows starting at zero.
