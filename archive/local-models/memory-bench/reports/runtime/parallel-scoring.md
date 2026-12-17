# Parallel scoring on a local CPU

Three additional workers reduced median MiniLM scoring time from 138.23 to 47.19 ms (2.93x) on a 12-core Apple M4 Pro.
The p95 fell from 162.49 to 51.40 ms (3.16x).
This improves one step in [local hybrid retrieval](../conversation-ranking/rerank.md).
It measures neither end-to-end archive latency nor a lead over an external system.

## When to use it

Set `TBRAIN_RERANK_WORKERS=3` before starting a local MCP server or CLI that uses hybrid search with reranking.
One or two extra workers are also supported.
The default remains serial because additional model sessions consume memory and can contend with other activity.
Hosted search does not offer local scoring.

The tokenizer and the pinned q8 model download stay in the main process.
The extra threads use the same local ONNX file and receive only the token tensors needed for one batch.
Tokens still encode private text.
They stay on the local machine and the workers keep no history or queue of requests.
Each session uses two inference threads, so three workers plus the main session can use eight CPU threads.

Each batch holds up to five passages.
Preserving the original batch boundaries matters because quantization and padding can depend on other inputs.
The reader restores the results in input order even when batches complete in a different order.
Busy, failed or unavailable workers leave their batches to the main session.
The normal failure path still applies if local scoring fails.
No worker starts for a single batch, and the sessions share a five-minute idle release.

## Paired measurements

Each row covers 30 timed questions after two initial pairs.
Both indexing setups used the same 60 distinct questions, split evenly between development and reserved.
We alternated serial and parallel scoring order with the model loaded, bypassing the ranking and score caches.
The timer includes tokenization, inference, communication with workers and cleanup.
It excludes archive selection, query embedding, model startup, downstream ranking, citation reads and network transport.

| User turns indexed | Split | Serial median / p95, ms | Three workers median / p95, ms |
| --- | --- | ---: | ---: |
| Opening | Development | 139.64 / 158.49 | 48.02 / 52.27 |
| Opening | Reserved | 147.75 / 165.18 | 47.43 / 50.29 |
| All | Development | 135.98 / 156.50 | 46.89 / 51.37 |
| All | Reserved | 136.44 / 165.00 | 46.09 / 52.19 |

All 120 measured pairs were over twice as fast with workers.
A second run of the replay command while a database evaluation shared the laptop measured 147.17 vs 52.62 ms at the median and 175.97 vs 80.26 ms at p95.
Parallelism does not guarantee this speedup at other loads.

Median process CPU time per request increased from 288.48 to 333.29 ms, about 16%.
In three fresh processes per setting with local weights on disk and the embedding model loaded, the median peak resident size increased from 636 to 949 MiB.
The median first scoring call including model startup fell from 422 to 334 ms.
These small startup samples included twelve searches per process for peak memory.
Node 26.15.0 ran the timings.
A separate Node 22.19.0 check produced the same ordered IDs with zero, one, two and three workers.

## Fidelity and reproduction

On 940 saved candidate sets from the two indexing experiments, all 18,786 scores matched the recorded serial values exactly.
The inputs are the candidates before reranking, including partial final batches.
This test isolates the model from subsequent changes to citation selection.
The complete database check compared both 470-question runs with the [current citation baseline](../personal-history/discussions.md).
With three extra workers and the same cached Nomic q8 document vectors, both result files matched the serial reader byte for byte.
The reader checked the text, role and identity of 46,252 message citations.
Complete coverage at five remained 377 with opening turns and 371 with all user turns.
Separate live checks verified identical scores after a failed worker model load, on retry and on simultaneous requests with reversed inputs.

Run the first command to summarize the stored timing pairs.
The second command reads the [pinned cleaned LongMemEval-S file](../README.md#how-to-run-it), loads the model and repeats the comparison on the 128 saved sets including warmups.
The weights may download on first use.
The replay checks for actual worker output, compares every score with serial inference on the same machine and fails on a missing or invalid batch.
Each [sample](../../results/conversation-ranking/rerank-batches.jsonl) records question ID, split, indexing setup, zero-based run number within the group, conversation and turn positions, and elapsed and CPU milliseconds for each mode.
The summary uses nearest-rank percentiles after excluding the first two pairs per group.

```sh
node experiments/memory-bench/compare-batches.mjs
node experiments/memory-bench/compare-batches.mjs "$dir/s.json"
```

To repeat the database check, set `TBRAIN_RERANK_WORKERS=3` in the environment of both [reader commands](../personal-history/discussions.md#reproduce), then run the same comparison.
Keep the original embedding precision and document batches fixed.

## Local search through five evidence reads

The first run measured a median of 160.13 ms with serial scoring and 66.08 ms with three extra workers (2.42x).
The p95 improved by 2.48x.
With a separate database and model replay sharing the laptop, the median speedup held at 2.37x but p95 fell to 1.71x.
These compare two configurations of Tbrain on the same machine.
They do not measure a lead over another product.

| Run | Scoring | Search median / p95, ms | Including five reads median / p95, ms | Pairs at least 2x faster with workers |
| --- | --- | ---: | ---: | ---: |
| [First](../../results/runtime/stdio-search.jsonl) | Serial | 157.15 / 177.37 | 160.13 / 180.92 | - |
| First | Parallel | 62.59 / 69.36 | 66.08 / 72.94 | 57 of 60 |
| [Concurrent replay](../../results/runtime/stdio-shared.jsonl) | Serial | 168.56 / 195.76 | 172.86 / 199.42 | - |
| Concurrent replay | Parallel | 69.23 / 112.82 | 72.83 / 116.42 | 42 of 60 |

Each run used two local MCP servers over stdio with PostgreSQL 17, Node 26.15.0 and the same Apple M4 Pro.
Each server handled the same 64 distinct queries once, alternating which server went first.
We discarded the first two pairs in each split and used nearest-rank percentiles for the remaining 60 pairs.
Each history used exact vector search and cached opening-turn Nomic q8 document embeddings in a disposable database.
Fixture loading, server startup and warmup are outside the measured times.

The timer starts before a hybrid search with reranking, a five-message per-conversation cap and a five-result limit.
It includes query embedding, retrieval, ranking, stdio transport and client parsing.
The second measurement ends after five sequential evidence reads with zero extra context and a 4,000-character limit.
Both configurations returned identical structured searches and reads on each question, including all 300 timed reads per configuration per run.
The first five message positions also matched the [discussion results](../personal-history/discussions.md).
This uses a different citation budget from the [one-citation experiment](../conversation-ranking/sessions.md).
The sample is too small to predict tail latency under sustained load.

To repeat the comparison, use the [isolated database setup and pinned input](../README.md#how-to-run-it).
The first command runs the two servers and writes new timings.
The second checks the sample and reports the new percentiles.
Each pair of times in the files is search time and total time in milliseconds.

```sh
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --stdio > "$dir/stdio.jsonl"
node experiments/memory-bench/compare-batches.mjs --stdio "$dir/stdio.jsonl"
```
