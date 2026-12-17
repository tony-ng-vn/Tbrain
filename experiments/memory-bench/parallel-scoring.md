# Parallel scoring on a local CPU

Three additional workers reduced median MiniLM scoring time from 138.23 to 47.19 ms (2.93x) on a 12-core Apple M4 Pro.
The p95 fell from 162.49 to 51.40 ms (3.16x).
This improves one step in [local hybrid retrieval](rerank.md).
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
The complete database check compared both 470-question runs with the [current citation baseline](discussions.md).
With three extra workers and the same cached Nomic q8 document vectors, both result files matched the serial reader byte for byte.
The reader checked the text, role and identity of 46,252 message citations.
Complete coverage at five remained 377 with opening turns and 371 with all user turns.
Separate live checks verified identical scores after a failed worker model load, on retry and on simultaneous requests with reversed inputs.

Run the first command to summarize the stored timing pairs.
The second command reads the [pinned cleaned LongMemEval-S file](README.md#how-to-run-it), loads the model and repeats the comparison on the 128 saved sets including warmups.
The weights may download on first use.
The replay checks for actual worker output, compares every score with serial inference on the same machine and fails on a missing or invalid batch.
Each [sample](data/rerank-batches.jsonl) records question ID, split, indexing setup, zero-based run number within the group, conversation and turn positions, and elapsed and CPU milliseconds for each mode.
The summary uses nearest-rank percentiles after excluding the first two pairs per group.

```sh
node experiments/memory-bench/compare-batches.mjs
node experiments/memory-bench/compare-batches.mjs "$dir/s.json"
```

To repeat the database check, set `TBRAIN_RERANK_WORKERS=3` in the environment of both [reader commands](discussions.md#reproduce), then run the same comparison.
Keep the original embedding precision and document batches fixed.
