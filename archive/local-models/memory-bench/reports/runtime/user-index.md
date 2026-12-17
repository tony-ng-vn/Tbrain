# An optional keyword index for user messages

On ten million synthetic passages, a fresh user-filtered blend search for a common word took 49.11 ms with the partial index and 178.08 ms without it.
This is a 3.63x speedup against the same Tbrain reader on a copy of the same database.
Narrower queries gained less.
The unfiltered control slowed down in the mixed workload.
Use the [optional migration](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/docs/tbrain.md#optional-index-for-searches-restricted-to-the-user) when user-only searches are common and user messages are a small fraction of the archive.

## Where time went

The fixture contains 50,000 conversations, 10,000,000 short messages and 100,000 random 768-dimensional vectors.
One message in seven has the legacy user label.
The term `ceramic` occurs in 100,000 live passages.
In separate PostgreSQL 17 plans, the old literal search visited 101,255 heap blocks and filtered out 85,714 rows by speaker.
The partial index returned 14,286 candidates and the parallel bitmap heap scan and its index touched about 14,300 shared blocks together.
The new broad keyword plan also used two workers.
The reader still performs the original role and provenance checks before selecting citations.

An initial index restricted only by speaker also qualified for the vector part of a user-filtered search.
In one plan PostgreSQL scanned all 1,428,572 entries and 303,151 heap blocks there.
That trial was discarded.
The final predicate additionally requires a non-null full-text vector.
A keyword match already implies this condition.
The vector search does not, so the separate vector plan used the HNSW index again.

The optional GIN index took 137,551,872 bytes beside the existing 919,773,184-byte full-text index.
The migration took 4.94 seconds on this local copy and 0.18 seconds to repeat.
It holds a write-blocking lock during construction.
Build time and maintenance costs will vary with message size, vocabulary and user share.
We did not measure concurrent ingestion.

## Fresh searches

Each entry reports the median of six run medians in milliseconds, followed by their range.
The p95 uses all 36 measured requests on each side.
Each pair returned identical complete responses.
The final column counts pairs in which the indexed database finished first.

| Query | Ordinary | Indexed | p95 ordinary / indexed | Faster |
| --- | ---: | ---: | ---: | ---: |
| Literal, user | 152.98 (151.81-157.03) | 24.22 (23.32-25.37) | 169.02 / 34.10 | 36 |
| Episodes, user | 171.89 (169.78-174.66) | 43.65 (43.07-44.02) | 175.82 / 46.97 | 36 |
| Hybrid, user | 178.20 (174.86-180.34) | 48.16 (47.70-48.52) | 182.88 / 53.58 | 36 |
| Blend, user | 178.08 (176.17-180.49) | 49.11 (48.24-49.74) | 196.42 / 55.07 | 36 |
| Passages, user | 159.84 (159.05-164.38) | 30.70 (30.55-31.42) | 173.65 / 32.94 | 36 |
| Blend, user, topic | 57.36 (57.11-59.12) | 47.74 (47.26-48.78) | 61.61 / 51.48 | 36 |
| Blend, user, selective | 24.71 (24.16-25.10) | 20.23 (19.94-21.31) | 25.93 / 21.45 | 36 |
| Blend, assistant, selective | 40.39 (39.73-40.84) | 41.25 (40.84-41.65) | 41.22 / 42.05 | 6 |
| Blend, unfiltered | 138.62 (138.03-140.06) | 156.73 (141.26-179.69) | 153.32 / 328.52 | 5 |

We reran the [two controls alone](../../results/runtime/user-index-controls.jsonl) because the unfiltered tail was slower in the [mixed workload](../../results/runtime/user-index.jsonl).
Unfiltered medians were 142.32 and 141.80 ms, with overlapping run ranges of 138.50-147.71 and 140.44-155.31 ms.
Assistant medians were 47.50 and 47.38 ms with overlapping ranges of 47.41-47.71 and 47.06-48.82 ms.
Neither slowdown reproduced in isolation.
One possible explanation is that the broad filtered searches warm different portions of the two archives.
These runs cannot isolate the cause.

The broad term was `ceramic`, the topic query was `track3 topic3` and the selective query was `track3 case3`.
We used the production local MCP search service with a dedicated connection per database on a shared M4 Pro.
Both copies used 64 MB work memory, resident q8 models, six embedding threads and one request at a time.
Each request cleared the ranking cache and included fresh question inference for vector modes.
Models, database pages and the operating system could stay warm.
The two sides alternated order within each run and switched starting sides between runs.
Each query had two warmup pairs, then six measured pairs per run.
All 342 mixed and 76 control pairs returned twenty results without errors.
We excluded startup, external transport and rendering.
This test measures local retrieval on repeated synthetic terms.
It cannot establish performance on a fully embedded archive or a lead over another product.

## Independent response check

We used the user files for five [ConvoMem personas](../public-benchmarks/convomem.md#reproduction).
For each persona we loaded all conversations in the file into one disposable database and ran each user question in episodes mode with the user filter.
All 441 responses matched before and after building the index.
All 4,410 returned citations matched the original user text up to the reader's 4,000-character limit and retained the correct original length.
This checks parity and attribution only.
The corpus organization differs from the original per-question evaluation.

## Reproduction

Run `node experiments/memory-bench/compare-user-index.mjs` for both saved comparisons.
The four values per side are the median, minimum and maximum of the run medians, then pooled p95.
For the public response check use the [pinned inputs](../public-benchmarks/convomem.md#reproduction) and a disposable loopback test database.

```sh
node experiments/memory-bench/check-user-index.mjs "$dir"
```

The scale runner requires the [ten-million-row fixture](scale.md) in `tbrain_ten_million` and a physical copy of it on the same disposable local PostgreSQL server.
With no other connections to the fixture, create a new copy and apply the migration only there.
Set `socket` and `port` to that server's Unix socket directory and port.
Use the same database owner for both sides.

```sh
set -eu
export BRAIN_SCHEMA=brain_dev EMBEDDING_DTYPE=q8 EMBEDDING_THREADS=6
copy=tbrain_role_copy
createdb -h "$socket" -p "$port" --strategy=file_copy -T tbrain_ten_million "$copy"
DATABASE_URL="postgresql://127.0.0.1:$port/$copy" npm run search:user-index
node experiments/memory-bench/compare-user-index.mjs "$socket" "$port" "$copy" > "$dir/mixed.jsonl"
node experiments/memory-bench/compare-user-index.mjs "$socket" "$port" "$copy" --controls > "$dir/controls.jsonl"
```
