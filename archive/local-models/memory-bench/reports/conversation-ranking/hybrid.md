# Local hybrid retrieval

The exact scan recovered all required sessions at five for 436 of 470 questions.
The partial index covered 22,354 of 231,595 passages across the 470 histories.
The [GBrain wave B0 report](https://github.com/garrytan/gbrain-evals/blob/main/docs/benchmarks/2026-10-21-external-ideas-wave-b-results.md) records 451 on this file with a hosted reranker.
[Attemory large](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md) reports 96.38% on the cleaned split.
The target is 462 at five.
These protocols differ and we did not reproduce the external run.

| Reader | All at 5 | Any at 5 | All at 10 | All at 20 | Gains / losses at 5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Keyword episodes | 422 | 459 | 449 | 457 | - |
| Hybrid with approximate index | 433 | 460 | 453 | 458 | 14 / 3 |
| Hybrid with exact scan | 436 | 460 | 454 | 461 | 16 / 2 |

The exact scan raised complete hits from 212 to 217 on 237 development questions and from 210 to 219 on the other 233.
There were no losses on the latter split.
Multi-session questions gained ten with no losses.
Temporal questions gained four and lost one, and preference questions gained two and lost one.
All 9,310 hybrid citations in the exact scan and 9,194 in the approximate run passed readback.
An independent cosine calculation agreed with the exact top five on every question.
One deeper ordering differed.
Three questions need six supporting sessions.
Even perfect ordering of the exact top twenty could only reach 458 at five.

## What changed

The reader considers the first 20 [lexically ranked episodes](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/episodes.md) and up to 20 indexed episodes.
It uses the nearest eligible passage per episode among up to 64 approximate neighbors with cosine similarity at least 0.45.
Both searches exclude redacted and sender-deleted passages and use the same source, role and time restrictions.
The score is reciprocal keyword rank plus 0.49 times reciprocal semantic rank, with zero for an absent rank.
The first keyword hit cannot be displaced because the runner-up can score at most 0.99.
Overlapping episodes use the lexical citation, with [passage selection](../passages/turns.md) applied after ranking in v0.73.0.
The similarity cutoff is a retrieval heuristic, not a confidence estimate.

## What we measured

We used one passage per nonblank turn and the [same cleaned LongMemEval-S file and protocol](../README.md#how-to-run-it).
Both modes ran against identical histories in the actual PostgreSQL reader.
The semantic index covers only the first nonblank user turn of each session, with its vector computed from the first 256 characters.
This is a fixed partial-index experiment.
Search uses all available evidence embeddings in normal operation.
A fully indexed archive can have different rankings, even for the same question.
The reader embeds the full question within the default character limit.
Nomic v1.5 ran locally with q8 weights and 768 dimensions.
We reused precomputed document vectors and checked 24 across three batches by recomputing them exactly.
Query text, message text and roles were available for retrieval.
Dates, answer flags, answer IDs and gold labels did not drive search.

The default harness removes the HNSW index only in its private test database for a repeatable exact vector scan.
The separate approximate run kept HNSW in place with the transaction's default breadth of 40.
Rolling back each history can leave index entries that compete for the next history's search budget.
Treat that run as a diagnostic.
Normal standalone hybrid requests use a minimum breadth of 200 when the driver confirms an idle connection.
The first keyword result was unchanged for every question that had one.

The first SHA-256 byte of each question ID assigns it to development below 128 and reserved otherwise.
We explored fusion weights on the development split.
Earlier experiments used the entire public dataset, so the reserved results are a check on this change only.
We verified evidence IDs, original excerpts up to 4,000 characters and roles through readback.
Recovering a labeled session does not guarantee the returned passage supports an answer.
The 30 abstention cases remain unscored.
There is no answer generator or judge in this experiment.

## Scale and cost

In a separate local PostgreSQL 17 probe, ten million short synthetic passages included 100,000 random vectors.
We added five embedded passages and asked five corresponding paraphrases, covering bicycle repair, a dinner reservation, pet vaccination, a leaking tap and photo backup.
After one warmup pass, we alternated the order of two settings on five paired repeats per question.
At HNSW search breadth 40 the intended citation ranked first on 10 of 25 calls.
With a minimum of 200 it ranked first on 25 of 25.
An earlier transaction-local run gave the same hit counts.
These are five distinct examples with random distractors.
They cannot establish accuracy on hard negatives or a fully embedded corpus.

With query vectors reused, median storage time rose from 15.7 ms (6.0-54.7) to 45.6 ms (24.4-317.3) in the autocommit run.
The shared machine had substantial concurrent load.
Timing includes retrieval and attribution, excluding network transport to the user and the follow-up citation checks.
The wider graph traversal costs more work.
The setting reverted after every call and existing transactions retained their caller's setting.
Neither the hosted service nor default literal queries use this path.

## Reproduce

For offline scoring use the first command.
For a database run, follow the pinned download and isolated loopback setup in the [ledger](../README.md#how-to-run-it).
The first model load may download weights.
The harness batches documents by length, separately per split, and skips previously embedded text.
Pass `--ann` alongside `--hybrid` to retain the approximate index.
Different runtimes and approximate nearest-neighbor indexes can produce different scores.

```sh
node experiments/memory-bench/compare-hybrid.mjs
node experiments/memory-bench/compare-hybrid.mjs experiments/memory-bench/data/hybrid-ann.jsonl
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --hybrid > "$dir/hybrid.jsonl"
node experiments/memory-bench/compare-hybrid.mjs "$dir/hybrid.jsonl"
```
