# Finding the right conversation

On 2026-12-16 the opt-in episode reader found every supporting session in five results on 422 of 470 cleaned LongMemEval-S questions.
This leaves 48 misses, down from 137 when simply skipping repeated sessions.
The reader won 95 questions and lost six against that control.
The [published GBrain default](https://github.com/garrytan/gbrain/blob/master/docs/eval-bench.md) reports 449 at five on the same file.
Halving its 21 misses requires 460 at five.
The [updated comparison](README.md) raises this to 462 using the stronger Attemory result.
We have not reproduced the external run or matched its model configuration.

## Paired archive searches

Each history uses a separate transaction with one episode per session and one passage per nonblank turn.
All three rows below use the real PostgreSQL reader, the same 470 histories and the same positive question terms.
The controls use the ordinary web-search reader with explicit OR operators.
The first row counts passage slots, so repeats consume the budget.
The second keeps paging until it has ten distinct sessions or exhausts the matches.

| Method | All at 5 | Any at 5 | All at 10 |
| --- | ---: | ---: | ---: |
| Passage order | 275 | 411 | 351 |
| First occurrence of each episode | 333 | 430 | 404 |
| Episode scoring | 422 | 459 | 449 |

The earlier [whole-session experiment](README.md) used a different ingestion unit and omitted roles.
Its results cannot serve as the control here.
Episode scoring considers up to 512 eligible passages and uses no embedding or reader model.
It weights rare terms, counts matching turns with diminishing returns and adds half the strongest length-adjusted passage score.
User turns have triple weight and common time and quantity terms get one fifth weight.
These are heuristics for personal recall.
Two preference, two temporal and two multi-session questions regressed.

We explored scoring choices on the 237 questions whose question ID hashes to a first SHA-256 byte below 128.
Complete hits rose from 158 to 212 there and from 175 to 210 on the remaining 233 questions.
The reserved portion had 40 gains and five losses.
Earlier experiments used the public set, so both parts are development evidence.
The harness reads question text, turn content and speaker roles for ranking.
It omits dates, answers, answer markers and original session identifiers.
The scorer maps returned evidence to original session positions and checks gold labels only after retrieval.
The 30 abstention cases remain outside the retrieval denominator.
Returning a gold session does not prove that its chosen passage answers the question.

## What still fails

Temporal questions account for 20 misses and multi-session questions for 22.
Three questions need six sessions and cannot fit into five.
All supporting sessions appear in the first ten for 449 questions and the first twenty for 457.
Both groups include the three six-session questions.
Even a perfect reranker could therefore reach at most 446 at five from the first ten and 454 from the first twenty.
Reaching 462 requires bringing in missing sessions for at least eight more questions even with perfect reranking.
Measure broader candidate retrieval before spending more on reranking.

The top ten rankings agreed on two full runs and stayed identical when requesting twenty results.
The last run read back all 9,143 episode hits through `readEvidence` and checked text and role against the original turn, up to the 4,000 character excerpt limit.

## Reproduce

Use the [pinned download and local PostgreSQL setup](README.md#how-to-run-it) with the same temporary directory.
Only the second command needs the database and dataset.
The last command compares rankings without storing conversation text.

```sh
node experiments/memory-bench/compare-episodes.mjs
node experiments/memory-bench/episodes.mjs "$dir/s.json" > "$dir/episodes.jsonl"
cmp "$dir/episodes.jsonl" experiments/memory-bench/data/episodes.jsonl
```

## Scale check

We also timed the first ten results on ten million synthetic short passages in 50,000 episodes on local PostgreSQL 17 with 64 MB work memory.
Each row has ten alternating pairs within a single read-only repeatable-read transaction after warming the query.
The storage call includes reading text and attribution and excludes authentication and transport.
Each pair had identical results with a fresh cache and with the same ranked IDs reused.
These are sample medians in milliseconds with minimum and maximum in parentheses.

| Matching passages | Fresh ranking | Reused ranking |
| ---: | ---: | ---: |
| 100 | 1.99 (1.68-3.17) | 0.70 (0.57-0.99) |
| 1,000 | 6.33 (5.73-7.91) | 0.81 (0.68-1.03) |
| 10,000 | 19.36 (18.36-20.67) | 0.92 (0.65-1.10) |
| 101,000 | 280.61 (273.37-437.42) | 0.98 (0.67-1.92) |

The 512 passage cutoff limits rescoring work.
PostgreSQL still ranks all initial matches, and a broad fresh search exceeded 100 ms.
The synthetic run cannot establish production p95 or the cache hit rate during writes.
