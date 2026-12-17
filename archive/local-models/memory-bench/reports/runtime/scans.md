# Parallel keyword scans for broad searches

On ten million synthetic passages, broad blend search took 155.41 ms at the median, down from 232.27 ms in v0.91.1.
With the starting order reversed it took 155.63 ms, down from 237.45 ms.
The updated reader won 54 of the 56 measured pairs for that query.
The responses were identical across all 512 scale pairs, including warmups and the other seven families.

The tradeoff is extra transaction work on short local hybrid and blend searches.
On 1,978 isolated LoCoMo questions, blend search through the MCP service went from 7.38 to 7.56 ms median and 11.11 to 11.42 ms p95.
The updated reader was faster on only 291 questions.
All first pages matched both the old reader and a repeat request through the updated service.

## Scale results

Entries are median / p95 in milliseconds.
Each row has 28 measured pairs in each run.
The rotating query uses trackN and topicN with N equal to 3 plus 17 times the iteration, starting at iteration zero.

| Query | Previous | Updated | Previous, reversed | Updated, reversed |
| --- | ---: | ---: | ---: | ---: |
| Blend, track3 case3 | 12.90 / 36.35 | 13.22 / 20.22 | 13.29 / 21.64 | 13.76 / 22.30 |
| Blend, track3 topic3 | 35.40 / 37.58 | 35.86 / 37.47 | 36.66 / 38.73 | 36.88 / 40.66 |
| Blend, rotating | 40.05 / 290.00 | 39.71 / 399.87 | 40.33 / 54.88 | 41.07 / 52.33 |
| Blend, track3 ceramic | 232.27 / 275.97 | 155.41 / 178.77 | 237.45 / 251.21 | 155.63 / 176.40 |
| Hybrid, ceramic | 197.67 / 235.45 | 133.82 / 164.08 | 200.92 / 203.72 | 134.47 / 145.02 |
| Episodes, ceramic | 195.39 / 213.35 | 132.00 / 142.48 | 198.09 / 204.65 | 132.46 / 134.41 |
| Literal, ceramic | 191.31 / 199.49 | 129.65 / 133.78 | 194.27 / 197.46 | 129.75 / 146.28 |
| Blend, ceramic, user only | 176.03 / 189.68 | 175.08 / 199.37 | 177.90 / 208.05 | 177.47 / 188.42 |

The second reader won every rotating pair in both runs.
The p95 increase in the first run did not recur after reversing the starting order.
The second run also had warmer data, so these results cannot attribute the increase to either version alone.
The fixed topic and selective queries showed small median increases in both runs.

Separate execution plans for the four broad unfiltered queries showed two workers each on v0.91.2 and none on v0.91.1.
Neither version launched workers on the selective, fixed topic or user-filtered probes.
The broad gains use more concurrent database resources.
Concurrent request throughput and other hosts remain unmeasured.

## How the reader uses PostgreSQL

The previous hybrid query both set the vector index search breadth and ranked the archive in one statement.
On this PostgreSQL 17 server, `set_config` and `pg_current_xact_id_if_assigned` each prevented parallel execution.
The latter checked whether a search with a ranking cache could see a transaction's own writes.

The CLI and MCP hold an exclusive database connection for each search.
A confirmed idle connection starts with no prior writes.
On that fresh ranking only, the reader can skip the transaction ID function.
It still checks the snapshot, database and reader identities, search path, recovery state and row policies.
Cache reuse always checks the full stamp including the transaction ID guard.
Unknown connection state and caller-owned transactions keep the previous behavior.

For hybrid or blend on a Unix socket or loopback host without a source filter, the reader sets the vector breadth in a short read-only transaction.
The ranking statement can then use workers.
It keeps the existing minimum of 200 and preserves higher settings.
The transaction ends before reranking and is rolled back on failure as well as success.
A retry without a projection starts a separate transaction.
The resident pool discards clients still in a transaction at release.
Remote and source-filtered hybrid requests keep the original single statement.
There is no change to scoring, the candidate budget or the PostgreSQL worker limit.

## Measurement

The [first](../../results/runtime/scans.jsonl) and [reversed](../../results/runtime/scans-reversed.jsonl) runs used a single connection to the [synthetic archive](scale.md), PostgreSQL 17, 64 MB work memory and up to two workers per gather.
The comparison used commit `8785881` and a fresh ranking cache per request, as on a new MCP search.
Each request asked for twenty results with no reranking.
The vector modes used the same precomputed q8 Nomic vector for both readers.
Timing covers the archive search function, including the transaction when used.
It excludes model inference, network transport to a client and subsequent evidence reads.

Each run alternated the first reader across sixteen iterations, repeated them in the opposite order and excluded the first two pairs per round and query family.
The reversed run also reversed which reader started the first round.
The two versions shared operating system and database caches.
Each pair checked the full responses, including the citations, and both runs checked the SHA-256 digests across rounds.
Percentiles use nearest ranks.
Twenty-eight measured pairs per row give a noisy p95.

The separate [LoCoMo timing pairs](../../results/runtime/scans-locomo.jsonl) used the production MCP search service with a test pool supplying one dedicated connection.
Each conversation had its own disposable database with committed synthetic test data from the public benchmark and exact vector scans.
We reused the same stored q8 embeddings as the [previous study](reuse.md).
Each question ran once per version in alternating order with a cleared ranking cache.
The new version then repeated the question without clearing its cache outside the timer.
Both checks compared full responses and the first page was also checked against the saved session order.
No real archive was read.
These results do not measure end-to-end hosted latency or performance against an external product.

## Reproduction

Run `node experiments/memory-bench/compare-scans.mjs` to validate the saved timing rows and summarize both studies.
For new scale measurements use a checkout of v0.91.1 with dependencies and the local synthetic fixture described in [the previous study](reuse.md#reproduction).

```sh
export EMBEDDING_DTYPE=q8
node experiments/memory-bench/compare-scans.mjs "$previous" "$socket" "$port" > "$dir/scans.jsonl"
node experiments/memory-bench/compare-scans.mjs "$previous" "$socket" "$port" --reverse > "$dir/scans-reversed.jsonl"
```
