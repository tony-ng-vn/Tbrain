# Searching inside a source

On 2026-12-16, a common word in one small source took 1.99 ms at the median, down from 117.54 ms on v0.77.0.
The same change cost 0.10 ms on a rare word in that source.
This measures the local archive reader with a warm database and no ranking cache.
It does not measure hosted latency, answer quality or a competing product.

## Paired keyword results

| Query and scope | Before min / median / max, ms | After min / median / max, ms |
| --- | --- | --- |
| ceramic, small source | 111.03 / 117.54 / 341.26 | 1.68 / 1.99 / 2.29 |
| ceramic, small source, user only | 140.42 / 146.82 / 161.88 | 1.28 / 1.51 / 1.88 |
| ceramic, small source, episode mode, up to three passages | 110.48 / 113.91 / 114.99 | 4.04 / 4.30 / 4.52 |
| ceramic, absent source | 108.44 / 111.83 / 114.08 | 0.74 / 0.93 / 1.19 |
| item3, small source | 0.78 / 0.82 / 0.91 | 0.89 / 0.92 / 1.11 |
| ceramic, large source | 138.27 / 140.06 / 154.01 | 138.46 / 139.55 / 149.65 |
| ceramic, all sources | 130.90 / 134.48 / 470.65 | 130.95 / 136.20 / 165.50 |
| item3, large source | 4.37 / 4.48 / 5.05 | 4.51 / 4.64 / 4.99 |

The [scale fixture](scale.md) has 50,000 episodes of 200 short synthetic passages in one source.
Of those ten million passages, 100,000 contain ceramic and one contains item3.
In a transaction rolled back after measurement, we added another source with eight episodes of 200 passages each.
All 1,600 contained ceramic, the third passage in each episode also contained item3, and every seventh passage was attributed to the user.

We called `searchArchive` for the first ten results on one connection with 64 MB work_mem, PostgreSQL 17.11, Node 26.15 and an Apple M4 Pro.
Each row used two warmup pairs followed by sixteen measured pairs alternating which reader ran first.
All 128 measured response pairs were deeply equal, including order, citations and continuation.
Once per row, we checked every returned quote outside the timer.
The small source used `readEvidence`.
The old fixture uses hashes cast to UUIDs, some of which fail the reader's UUID validation, so the large and unrestricted controls checked stored quotes by ID in SQL.
The timing sample is too small for a reliable tail estimate.

## Why the limits matter

A global keyword index can find one rare match more cheaply than reading a whole small source.
For a common word it can touch 100,000 unrelated heap pages before discarding the matches.
The new query checks for a 33rd episode or a 4,097th passage in the same snapshot.
Either overflow selects the normal indexed query with the full source filter.
The bounds limit the materialized rows, not the number of index entries PostgreSQL might visit.
They are engineering choices, not measured optima for every source size or passage length.

An earlier version combined both scans before sorting.
That prevented parallel keyword search on the large source and raised its median from 140.78 to 213.35 ms.
Keeping the sort and limit inside each branch restored two workers and a bounded sort in the observed plan.
The inactive branch did not read evidence.

## Paraphrases

In a separate regression test, 300 passages from another source were closer to the synthetic question vector than either passage in the requested source.
With sequential scans disabled and HNSW search breadth set to ten, the previous reader returned no hit for the user.
The new reader compared eligible vectors inside the source and returned the correct original message.
The test also checks assistant attribution, a date cutoff and sender deletion.
The pagination test reaches the last passage at both limits, at 33 episodes and at 4,097 passages.

Run `node --test tests/tbrain-batch.test.mjs` with a disposable loopback test database to exercise those cases.
This constructed miss gives no estimate of how often real paraphrases are lost.
The 64-neighbor cutoff and the [open unfiltered retrieval targets](../README.md) remain in place.
