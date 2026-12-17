# When one conversation takes every nearest slot

A second conversation can contain a relevant message even when the first has dozens of closer matches.
The old local hybrid reader stopped at 64 passages before grouping them by conversation.
For small sources the reader now compares every eligible vector.
Elsewhere it takes up to 200 passages, matching the existing default local HNSW search breadth.
A caller with an open transaction still controls its own index settings.
Neither path changes the minimum similarity, the first keyword result, the 20 semantic conversations or the requested one to five citations per conversation.

## Measured effects

The local PostgreSQL 17 [scale fixture](../runtime/scale.md) had ten million short passages, including 100,000 random distractor vectors.
We added two conversations in a rolled-back transaction.
One had repeated passages closer to a synthetic query than the single eligible passage in the second.
There were no keyword matches.
A hit means the second conversation's passage was returned and matched its source on readback.

| Probe | Old hits | New hits | Old median / p95, ms | New median / p95, ms |
| --- | ---: | ---: | --- | --- |
| Dense vectors, 96 closer, index | 0 | 30 | 5.60 / 6.15 | 5.90 / 6.49 |
| Dense vectors, 96 closer, source specified | 0 | 30 | 1.61 / 1.87 | 1.59 / 2.27 |
| Ring, 96 closer, index | 0 | 0 | 8.93 / 9.48 | 9.50 / 10.00 |
| Ring, 96 closer, source specified | 0 | 30 | 1.56 / 1.80 | 1.52 / 1.87 |
| Ring, 4,095 closer, source specified | 0 | 30 | 11.07 / 11.37 | 12.08 / 12.58 |
| Same source with up to five citations | 0 | 30 | 11.34 / 11.76 | 12.51 / 15.22 |

Each row represents 30 alternating pairs after three warmup pairs on one connection with 64 MB work_mem and HNSW breadth 200.
We timed local archive search without ranking reuse, model inference, transport or the follow-up read.
The host also ran an embedding job.
These are repeated calls on the same graph, not 30 independent questions.

The dense probe used a normalized random direction and nearly orthogonal random perturbations.
The second conversation appeared at position 97 in a direct index check.
The ring probe used a common axis with two circular coordinates and a small increasing fourth coordinate.
The index missed the second conversation there and in two additional probes along a line.
One line probe returned only 15 of 97 eligible messages even when asked for 200.
A higher SQL limit cannot recover messages that the approximate index omits.
A source filter makes the comparison exact only [within the documented limits](../runtime/source-scope.md).

An initial implementation sorted all 4,096 qualifying passages again when choosing extra citations.
We now assign a passage's position within its conversation once and carry at most the requested number into the final merge.
Extra candidates can still cost time, especially with many similarly ranked messages.

## Regression checks

Run `node --test tests/tbrain-batch.test.mjs` with an isolated loopback test database.
The repeated-message test disables index scans to separate SQL selection from approximate graph traversal.
It checks the two conversations, pagination, the per-conversation cap, original text and sender deletion.

The [LongMemEval-S replay](../passages/deeper.md#reproduce) used the same cached opening-message vectors and read back 22,879 citations.
All 470 output rows matched the stored rankings byte for byte.
With only one vector per conversation, that fixture cannot test competition between many messages from one conversation.
These results establish no gain on the public retrieval targets.
