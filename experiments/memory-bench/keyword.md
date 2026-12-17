# Broad keyword searches

On December 17, 2026 we compared v0.136.0 with 79b36f7 on the same open PostgreSQL 17 connection.
The [optional keyword index](../../docs/tbrain.md#optional-index-for-frequent-single-words) reduced full-text heap visits by about 94% on single terms matching 10,000 short synthetic passages.
It increased the median time for unique identifiers.
It has no effect on exact substring search.

## Why it can skip matches

For a single positive lexeme, a passage with one ordinary position scores the same regardless of where that position occurs.
The existing first stage sorts by cover density descending and UUID ascending.
The partial GIN index includes IDs below 10000000-0000-0000-0000-000000000000 and every vector that might contain repeated or above-default positions.
The [PostgreSQL vector representation](https://www.postgresql.org/docs/17/datatype-textsearch.html) separates positions with commas and marks higher weights with A, B or C.
A matching character inside a lexeme merely includes an extra row.
The predicate uses the C collation.

Every omitted row has a high ID and at most the score of one ordinary occurrence.
The reader computes that bound with the same PostgreSQL scoring function.
It uses the early results only when the whole required page beats the bound or ties it with lower IDs.
All preceding rows then qualify as well.
This requires the lookahead row for literal search and the full 512 candidates for message or episode ranking.
An absent index, a short page, a query with multiple parsed nodes or a tie beyond the cutoff keeps the original full search.
Both paths share a snapshot and visibility filters.

## Ten million synthetic passages

We timed 20 paired ten-hit requests per row on the [scale fixture](exact.md).
The control and candidate alternated who ran first.
All 180 pages matched, including order and continuation.
We reopened 1,260 candidate citations and checked ID, role and text.
The time in milliseconds excludes readback, transport and planning diagnostics.
The counts are median full-text bitmap heap blocks from a separate execution plan after both timings.

| Mode | Matches | Median before / after | p95 before / after | Blocks before / after |
| --- | ---: | ---: | ---: | ---: |
| Messages | 10,000 | 24.37 / 4.55 | 40.11 / 6.23 | 10,000 / 623 |
| Episodes | 10,000 | 23.30 / 3.92 | 24.72 / 4.75 | 10,000 / 621 |
| Literal | 10,000 | 20.84 / 1.86 | 22.11 / 2.49 | 10,000 / 620 |
| Messages | 1,000 | 3.12 / 3.37 | 6.37 / 6.71 | 1,000 / 1,058 |
| Episodes | 1,000 | 3.41 / 3.54 | 6.01 / 6.25 | 1,000 / 1,061 |
| Literal | 1,000 | 2.90 / 0.77 | 3.15 / 1.15 | 1,000 / 59 |
| Messages | 1 | 1.03 / 1.37 | 3.12 / 3.37 | 1 / 1 |
| Episodes | 1 | 0.90 / 1.28 | 1.23 / 1.58 | 1 / 1 |
| Literal | 1 | 0.45 / 0.72 | 0.94 / 1.19 | 1 / 1 |

All 60 broad pairs improved in the [recorded run](data/keyword-scale.jsonl).
Early selection followed by fallback costs extra work, especially for short or rare lists.
The index added 60,399,616 bytes and the build command took 5.93 seconds locally.
These short messages rarely repeat a term, and their IDs are well distributed.

The OS and database caches were not reset.
In two earlier runs with seed 271, broad message medians moved from 271.34 and 538.76 ms to 5.58 and 5.79 ms.
The table uses different terms with seed 811.
In that run, counting only the ten requests per reader that ran first, broad message medians were 26.35 and 5.64 ms.
Neither the earlier runs nor this one establishes a cold-start guarantee or a competitor speedup.

## Longer public messages

We also combined 2,000 session IDs from the [pinned LongMemEval-S file](episodes.md) into one physical archive.
All 120 paired pages matched and 1,200 citations reopened.
This test measures storage and search overhead only.
The [public run](data/keyword-public.jsonl) includes the same 20 words per mode before and after index installation.
Literal median time with the index fell from 10.84 to 1.84 ms.
Messages rose from 13.12 to 13.28 ms and episodes from 13.10 to 13.16 ms.
Without the index, the new reader changed the literal median from 10.49 to 10.92 ms.
The additional index used 6,922,240 bytes beside the existing 9,445,376-byte GIN index on 20,511 passages.
Many long texts repeat words, so this cost can approach that of a second full index.
Write throughput and hosted latency remain unmeasured.

## Reproduce

Use a separate checkout of 79b36f7 with its dependencies available as the control.
Use [isolated local databases and the pinned public file](README.md#how-to-run-it).
The public script creates its own disposable database.
For the scale step both URLs must point to the disposable ten-million-passage fixture.

```sh
node experiments/memory-bench/keyword-public.mjs "$dir/s.json" "$control"
BRAIN_SCHEMA=brain_dev npm run search:keyword-index
node experiments/memory-bench/keyword-scale.mjs "$socket" "$port" "$control"
```
