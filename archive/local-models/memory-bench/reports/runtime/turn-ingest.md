# Writing and indexing one turn at a time

All ten Tbrain runs finished below the 138 ms per-turn target on the public Agent Memory Bench conversation.
That target is half the 276 ms reported for [GoodMem with its recommended configuration](https://github.com/hamza-dev-tech/agent-memory-bench/blob/9be9d650a3ff853944bfc5b9e35ecd7b41e39e91/results/run-2026-09-23/RESULTS.md), the fastest of the six published settings.
GoodMem used vendor hosting.
Tbrain ran locally on an Apple M4 Pro with PostgreSQL 17 and q8 Nomic embeddings.
We did not rerun the other products on matching hardware or transport.
The measurements clear the numerical target under local conditions and leave the head-to-head comparison open.

## Results

Each value is in milliseconds per turn.
The median and range describe five whole-conversation averages at each thread count, with run order reversed on alternating pairs.
The archive column counts only the transfer through commit and is included in the total.

| Embedding threads | Archive median | Total median | Total range | Turns read back per run |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 1.397 | 22.658 | 22.546 to 23.274 | 419 |
| 6 | 1.361 | 16.122 | 15.921 to 16.390 | 419 |

Most of the time came after the archive commit, during embedding and indexing.
Six threads reduced the median total by 29% on these short turns.
More threads can increase contention on a busy host, and these results do not cover long documents.
The default thread count stays at two.

The [stored runs](../../results/runtime/turn-ingest.jsonl) had identical ordered results for all 120 passage searches.
Of 92 answerable questions, 70 retrieved at least one annotated turn and 60 retrieved every annotated turn at ten.
The earlier [search replay](../public-benchmarks/probes.md) found some evidence on 72 and complete evidence on 60.
That replay grouped turns by session, embedded in batches and used exact vector search.
This experiment uses one episode per turn, individual embeddings and the normal vector index.
The difference cannot be attributed to any one of those changes.
Neither measurement tests generated answers or refusals.

## What the timer covers

Use the public conv-26 conversation from [Agent Memory Bench](../public-benchmarks/probes.md).
Process its 419 nonempty turns in session order, preserving the timestamp, speaker and trimmed text in the benchmark's format.
Start a fresh Node process and a new disposable PostgreSQL database for every run.
Keep synchronous commit and fsync enabled.
Start timing after creating the source, before the first transfer and before loading the locally cached q8 Nomic weights.

Write one turn at a time through the portable archive importer.
Each turn gets a separate receipt and episode.
Wait for the guarded embedding sweep scoped to that receipt to fill exactly one evidence row before starting the next turn.
Both database commits, model loading, inference and index updates count.
Divide total wall time by 419.
Process startup, corpus loading, source registration, initial model download and verification are outside the timer.
This measures serial ingestion in a local process with an open database connection.
The normal importer can acknowledge a transfer before semantic indexing finishes.

Check the committed receipt, distinct evidence ID, indexed count, original text, speaker and archive association for every turn.
Then run all 120 logged queries in passage mode against that same database with its vector index intact.
Check the text, speaker and receipt of each hit before converting IDs to public turn labels.
Give credit for complete coverage only when every labeled turn appears among the first ten.
Two answerable questions without labels count as misses.
The 28 adversarial questions are replayed but do not earn evidence credit.

## Reproduce

Run `node experiments/memory-bench/compare-ingest.mjs` to check the stored records.
For a new measurement follow the [public replay setup](../public-benchmarks/probes.md#reproduce) and use a loopback test database with pgvector.
Each output file must be new.
Run in Bash from the repository root.

```bash
set -e
bench=experiments/memory-bench
out=$(mktemp -d)
files=()
for threads in 2 6 6 2 2 6 6 2 2 6; do
  file="$out/run-${#files[@]}.json"
  EMBEDDING_DTYPE=q8 EMBEDDING_THREADS=$threads node "$bench/turn-ingest.mjs" \
    "$dir/locomo10.json" "$dir/probes.jsonl" "$file"
  files+=("$file")
done
node "$bench/compare-ingest.mjs" "${files[@]}"
```
