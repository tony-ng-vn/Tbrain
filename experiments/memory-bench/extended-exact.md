# Exact search in longer messages

On December 17, 2026 the optional v0.141.0 plan cut median exact search and citation time from 21.95 to 4.70 ms on 20,823 public passages.
It took more space, increased insert costs and was slightly slower at the median on ten million short passages.
Use the [operator instructions](../../docs/tbrain.md#extended-exact-search-for-longer-messages) to decide whether to enable it.

## What changes

The [default plan](exact.md) checks every quote over 2,000 bytes for a match that could fall beyond the indexed prefix.
The optional plan splits these into two disjoint scans.
A partial trigram index covers the complete original text of messages from 2,001 through 8,192 bytes.
A second partial index lists the IDs of larger messages, which still receive the full substring test.
An indexed LIKE pattern can admit extra candidates.
The original case-sensitive test and the visibility rules apply before paging.
No text is split or rewritten, so a match can span either boundary.

We chose the cap after checking message lengths in three public samples.
In the second sample, a trial with a single OR condition took 23.14 ms versus 23.49 ms on the original plan.
Separating the scans brought the trial to 4.88 ms versus 23.26 ms.
A separate plan showed the medium index returning seven candidates and only 14 overflow rows requiring examination.
The numbers below use the third sample for timing, without tuning on its individual queries.
The corpus was already used in earlier work, so this is not a blind evaluation.

## Matched reads

The [public measurements](data/extended-exact-public.jsonl) use session IDs 4,001 through 6,000 in insertion order from the same [verified LongMemEval-S file](compact-keyword.md).
There were 4,292 messages over 2,000 bytes, including 15 over 8,192 bytes.
We took the first ten unique trimmed excerpts per starting offset from windows of 32 Unicode characters.
For each offset these came from messages long enough to contain the full window.
The [synthetic control](data/extended-exact-scale.jsonl) uses ten distinct item identifiers.
No synthetic quote qualified for either additional index.

| Query start, zero-based | Pairs | Median ms, default / extended | p95 ms, default / extended |
| --- | ---: | ---: | ---: |
| 1,984 | 20 | 21.88 / 4.54 | 25.25 / 6.99 |
| 2,200 | 20 | 21.75 / 4.61 | 22.86 / 5.52 |
| 8,400 | 20 | 23.24 / 4.82 | 35.40 / 6.96 |
| All public | 60 | 21.95 / 4.70 | 26.91 / 6.96 |
| Ten million short passages | 20 | 7.86 / 8.36 | 15.45 / 15.26 |

Both arms used the same PostgreSQL 17 snapshot with all indexes present.
Each query ran in both orders, one request at a time through the in-process HTTP MCP handler with simulated grants.
The timer includes JSON handling, search and a separate evidence read.
It excludes setup, index creation, status checks, network and model work.
Every pair returned the same single hit, attribution and citation readback.
The harness checks that the intended SQL actually ran.

All 60 public pairs improved, with times ranging from 20.91 to 40.05 ms before and 3.70 to 7.97 ms after.
The median time inside database calls fell from 21.10 to 3.85 ms.
On short passages only seven of 20 pairs improved, with ranges of 6.60 to 45.91 ms and 6.73 to 18.69 ms.
There is no demonstrated speedup there.

## Write and storage costs

The two public indexes occupied 9,568,256 and 16,384 bytes, compared with 26,050,560 bytes for the existing prefix index.
They took 857 ms to build in one local trial.
The [write replay](data/extended-exact-insert.jsonl) used two empty disposable databases, one with the additional indexes.
It alternated which database received each committed batch first.
Across 20 full batches of 1,000 passages, median insert time rose from 238 to 295 ms.
The respective ranges were 167 to 338 ms and 205 to 377 ms.
Including the last partial batch, summed insert time rose from 5.20 to 6.29 seconds.
The reader verified all 20,823 stored IDs, speaker labels, offsets and texts across the two databases.
The test times evidence inserts with existing episodes.
It excludes source setup, transfer validation, background maintenance after the test and hosted contention.

These results do not measure competitor performance, common-query latency or archives dominated by very long messages.
A write-heavy archive can reasonably keep the default.

## Repeat

Use the disposable PostgreSQL setup from [the default comparison](exact.md) and a separate ten-million-passage fixture with both default exact indexes.
The extended indexes are built inside a transaction and rolled back at the end of the read benchmark.

```sh
node experiments/memory-bench/exact-bootstrap.mjs --public "$file" --extended
node experiments/memory-bench/exact-bootstrap.mjs "$socket" "$port" --extended
node experiments/memory-bench/exact-insert.mjs "$file"
```
