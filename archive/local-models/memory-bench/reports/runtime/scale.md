# Scale run on 2026-12-16

The repeated keyword path passed a narrow local timing test.
The broader goal is still open.
No live hosted latency or answer quality was measured.

## Archive search

The fixture had ten million short synthetic passages in 50,000 sessions in a disposable local PostgreSQL 17 database.
The measured path ran a JSON-RPC tools/call request through the hosted MCP handler, access-token check, SQL, serialization and JSON consumption.
It excluded the external network and rendering.
The local process used a single concurrent request, 64 MB work_mem and warm connections.
Two warmup pairs preceded 25 alternating pairs for each repeated question.
The baseline used the same code with a fresh cache identity each time.
The other side reused the pool identity.
All 150 first-page pairs and five further pagination and role probes had identical structured-response SHA-256 digests, with no request failures.
The uncached side ranked on all 150 first pages and the warm side ranked on none of them.

| Query | Normal min / median / p95 / max, ms | Warm min / median / p95 / max, ms |
| --- | --- | --- |
| item3 | 1.37 / 2.04 / 3.76 / 4.88 | 1.40 / 1.73 / 4.75 / 5.10 |
| case3 | 1.70 / 2.30 / 4.52 / 6.52 | 1.32 / 2.08 / 3.28 / 3.29 |
| track3 | 3.85 / 4.63 / 7.70 / 26.71 | 1.37 / 1.87 / 3.56 / 4.15 |
| topic3 | 23.89 / 27.29 / 117.29 / 299.31 | 1.49 / 2.13 / 4.08 / 4.51 |
| ceramic | 246.13 / 266.15 / 1427.16 / 2978.84 | 1.72 / 2.11 / 4.56 / 4.77 |
| ceramic, user role | 198.67 / 220.72 / 507.14 / 1022.45 | 1.80 / 2.20 / 2.92 / 3.98 |

On ceramic the database accounted for 265.21 ms of the 266.15 ms baseline median.
The original plan ranks 100,000 matches and touches about 100,000 heap blocks.
A valid hit reads the eleven ordered IDs, including the lookahead, by key.
The warm SQL median was 0.84 ms.
The shared laptop had a high load and the rare item query showed no reliable gain.
The repeated workload gives no estimate of the real hit rate or latency of unseen questions.

Each MCP cache holds up to 128 pages of IDs keyed by a digest of the request parameters and schema.
A database snapshot and reader identity must still match inside the same statement that reads current text and attribution.
Writes elsewhere in the cluster can invalidate an entry and cost an extra query.
Replicas, active row policies and transactions with assigned IDs bypass reuse.
Unrelated processes and separate serverless instances do not share the cache.
The earlier static list missed a newly inserted first result and was discarded.
The regression test checks the writer before and after commit and a read inside a rolled-back transaction.

## Semantic diagnostic

The same ten million passages included 100,000 random 768-dimensional distractor vectors.
Five extra synthetic passages were embedded with the local model in a rolled-back transaction.
Five paraphrases covered a bicycle repair, dinner reservation, pet vaccination, leaking tap and photo backup.
After one warmup pass, each question ran five more times through the evidence-only recall function.
The runs used local query embedding reuse and the real HNSW index.
The metric counts a success only when the intended evidence ID appears in the final provenance.

| Search setting | Candidate first | Correct final citation | Local median / p95, ms |
| --- | ---: | ---: | ---: |
| Default | 5/25 | 0/25 | 3.99 / 16.55 |
| ef_search 200 | 25/25 | 5/25 | 18.53 / 35.93 |

These are five distinct problems with repeated measurements, not 25 independent questions.
The wider search found the intended vectors with similarities from 0.637 to 0.703.
Four of five fell below the 0.70 threshold for a vector-only match.
Both runs completed without lane errors.
The diagnostic used separate runs and random distractors, so the timing difference is exploratory.
No confidence threshold or vector setting changed in production.
Next test calibrated abstention against hard negatives, source exclusions, time and role filters with representative embeddings.
A fully embedded ten-million-passage corpus and a remote end-to-end p95 below 500 ms remain untested.
