# Wider search across conversations

This comparison records v0.84.0.
See [conversation openings](openings.md) for the subsequent change to reranking.

With all user turns indexed, wide hybrid search returned all required conversations by position 40 for every one of the 470 cleaned LongMemEval-S retrieval questions.
That includes one additional development and one additional reserved question.
At five, the best reranked count stayed at 438.
Finding the right conversation still leaves the work of selecting the right message.

## Paired results

Each number counts questions with every labeled conversation or every labeled message at the given cutoff.
Each pair compares standard and wide search with the same reranking setting.

| User turns indexed | Rerank | Cutoff | Complete conversations | Gains / losses | Complete messages |
| --- | --- | ---: | ---: | ---: | ---: |
| Opening | No | 20 | 461 / 465 | 4 / 0 | 269 / 271 |
| All | No | 20 | 463 / 465 | 2 / 0 | 267 / 267 |
| Opening | No | 40 | 463 / 468 | 5 / 0 | 270 / 272 |
| All | No | 40 | 468 / 470 | 2 / 0 | 268 / 268 |
| Opening | No | Through exhaustion | 463 / 469 | 6 / 0 | 270 / 272 |
| All | No | Through exhaustion | 468 / 470 | 2 / 0 | 268 / 268 |
| Opening | Yes | 5 | 436 / 436 | 0 / 0 | 268 / 268 |
| All | Yes | 5 | 438 / 438 | 0 / 0 | 267 / 267 |
| Opening | Yes | 10 | 452 / 456 | 4 / 0 | 268 / 271 |
| All | Yes | 10 | 454 / 454 | 1 / 1 | 267 / 267 |

At twenty, the opening index gained three complete conversation hits on the 237 development questions and one on the 233 reserved questions.
The expanded index gained two on development and none on reserved.
The paired 95% bootstrap intervals for net change at twenty were 1 to 8 and 0 to 5 questions respectively, using 10,000 resamples.
At ten with reranking, all complete conversation gains and the single loss were on development.
Session nDCG at ten moved from 0.95432 to 0.95589 on the opening index and from 0.95579 to 0.95580 on the expanded index.

We tried different keyword and vector rank weights, similarity cutoffs and pool sizes on development before checking the selected rule on reserved.
We then revised citation retention after inspecting results across the two splits.
These are exploratory comparisons on a reused benchmark.
The intervals do not account for rule selection.
The final reader checked 48,705 citations on the opening index and 52,247 on the expanded index across the three searches.
It measured retrieval only, with no answer generation or abstention evaluation.

## Competitive targets

[Attemory large](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md) reports complete session recall of 96.38% at five on cleaned LongMemEval-S.
Halving the reported error requires 462 complete hits on the 470 non-abstention questions.
The wider pool makes that score theoretically possible using the first 20 candidates, with no room for an ordering mistake.
Three questions require more than five conversations and five more lack a required conversation at twenty.
The previous [ordering ceilings](sessions.md) were 458 and 460 respectively.

[GBrain wave B](https://github.com/garrytan/gbrain-evals/blob/main/docs/benchmarks/2026-10-21-external-ideas-wave-b-results.md) reports 464 complete hits at ten and a best nDCG at ten of 0.9694 in a separate configuration.
The corresponding targets are 467 hits and 0.9847.
Even perfect ordering of these first twenty could reach only 465 at ten.
To hit both targets the reader must look beyond those twenty or improve which conversations enter the pool.
The external numbers are published comparisons from different pipelines.
We have not reproduced those runs.
The local scorer follows LongMemEval's convention of weighting the first two positions equally.

## Ranking and evidence

Use `wide: true` in local hybrid search with the default single citation per conversation.
The CLI equivalent is `--mode hybrid --wide`.
The ordinary keyword and semantic rankings keep their first ten combined results in order.
For the remaining places, the reader adds reciprocal keyword and semantic ranks with equal weight.
It considers up to 40 conversations per method and allows semantic similarity down to 0.40 instead of 0.45.
Both methods reuse the same filtered candidates as the original search.
No extra vector scan, model or database migration is required.
The approximate neighbor window is still bounded, and filters can leave fewer than 80 distinct results.

An early version chose a new keyword citation when the wider keyword list found a previously semantic-only conversation.
That lost one complete message hit at twenty on the opening index.
The final version preserves the selected citation for every conversation already present in ordinary hybrid search.
Only its position after ten can change before reranking.
The reranker can then promote a new candidate from the first twenty, keeping only the first hit fixed.
Use the [multi-message setting](../personal-history/discussions.md) when several passages from one conversation matter.

## Cost on a large archive

We timed the first 20 hits without reranking on ten million synthetic passages in PostgreSQL 17 on an Apple M4 Pro.
We warmed each query once, alternated which search ran first, discarded the first two pairs per group and kept 24 pairs per group.
The handler used cached q8 query embeddings, no ranking cache, a 64 MB work memory setting and read-only autocommit.
The benchmark checked that both searches returned the same first ten hits.
The clock excludes evidence reads and transport.
Two separate LongMemEval replays shared the machine.
Small samples and concurrent load make the tail estimates noisy.

| Query | Standard median / p95, ms | Wide median / p95, ms |
| --- | ---: | ---: |
| Track | 14.82 / 34.23 | 16.09 / 37.18 |
| Topic | 53.22 / 68.20 | 52.73 / 68.49 |
| Ceramic | 274.94 / 502.98 | 272.00 / 422.18 |

The [timing pairs](../../results/conversation-ranking/wide-scale.jsonl) store standard then wide milliseconds.
Track and topic queries append the decimal value of 3 plus 17 times the zero-based iteration number to the lowercase name.
Ceramic uses the same lowercase word each time.
In an earlier pass without warming each query, the first lookup frequently spent far longer reading the data.
These results apply only to warmed lookups and establish no competitive speedup.

## Reproduce

Use [the timeline replay](../personal-history/timeline.md#reproduce) to check the current reader.
Use commit `5d723f3` for the commands below.

Use the [pinned cleaned LongMemEval-S input and loopback database setup](../README.md#how-to-run-it).
The first command summarizes the stored data offline.
The other commands run the current reader and check every result against the saved [opening](../../results/conversation-ranking/wide-opening.jsonl) and [all-user](../../results/conversation-ranking/wide-expanded.jsonl) citations with the [updated order](../personal-history/counts.md).
Use commit `1a1bb6b` for both the reader and comparator to reproduce the original order.

```sh
node experiments/memory-bench/compare-wide.mjs
EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3 node experiments/memory-bench/episodes.mjs "$dir/s.json" --wide > "$dir/wide-opening.jsonl"
EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3 node experiments/memory-bench/episodes.mjs "$dir/s.json" --wide --all-users > "$dir/wide-expanded.jsonl"
node experiments/memory-bench/compare-wide.mjs "$dir/wide-opening.jsonl" "$dir/wide-expanded.jsonl"
```

The measured runs reused cached q8 document vectors in the original batch order.
Each question used an isolated history, exact vector selection and all pages through exhaustion.
Each record holds zero-based conversation and turn pairs plus a permutation of the wide pairs for the reranked result.
The reader compared the short page with the first five hits of the longer page and checked the source, role and text of each returned passage.
The comparator checks all 470 question IDs, uniqueness, the original prefix, citation retention and the permutation boundaries.
The previous reranked comparison uses the [v0.83.0 top ten](sessions.md).
