# Choosing twenty conversations from forty candidates

With every user turn indexed, local wide reranking retrieved all required conversations in the top ten on 465 of 470 cleaned LongMemEval-S questions.
That is four more than the previous reader and one above the [published GBrain wave B count](https://github.com/garrytan/gbrain-evals/blob/main/docs/benchmarks/2026-10-21-external-ideas-wave-b-results.md).
The external system was not rerun.
A one-question difference on reused histories does not establish a competitive lead.
The [half-error targets](../README.md#the-first-measurable-gap) remain 467 complete questions at ten and 462 at five.

## Paired results

Opening indexes the first user message, and expanded indexes every user message.
Each pair compares v0.86.0 with the updated reader under the same conditions.
Neither index lost a previously complete conversation or message hit at any reported cutoff.

| Index | Cutoff | All conversations | Any conversation | Session nDCG | All messages |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 5 | 446 / 446 | 464 / 464 | 0.95250 / 0.95271 | 269 / 269 |
| Expanded | 5 | 446 / 447 | 464 / 464 | 0.95501 / 0.95600 | 267 / 267 |
| Opening | 10 | 459 / 459 | 467 / 467 | 0.95784 / 0.95826 | 271 / 271 |
| Expanded | 10 | 461 / 465 | 468 / 468 | 0.96095 / 0.96303 | 267 / 267 |
| Opening | 20 | 465 / 468 | 470 / 470 | 0.96035 / 0.96122 | 271 / 272 |
| Expanded | 20 | 466 / 468 | 469 / 469 | 0.96245 / 0.96403 | 267 / 268 |
| Opening | 40 | 468 / 468 | 470 / 470 | 0.96087 / 0.96122 | 272 / 272 |
| Expanded | 40 | 470 / 470 | 470 / 470 | 0.96360 / 0.96470 | 268 / 268 |

The expanded index gained three complete top-ten questions on development and one on reserved.
The single top-five gain was on development.
The paired 95% bootstrap interval at ten was 1 to 8 questions overall and 0 to 3 on reserved using 10,000 resamples.
The intervals omit the effects of tuning.
Four of the five remaining top-ten misses involved temporal reasoning and one involved a knowledge update.
In an offline reconstruction of the model inputs, four misses had all required conversations in the twenty selected candidates.
The fifth needed a conversation ranked 26th before reranking that did not enter the final batch.

## How it works

The [previous reader](similarity.md) scored the first twenty citations even when a later conversation closely matched the subject of the first five.
The updated reader always keeps the first fifteen candidates, preserving the first three five-passage MiniLM batches.
Positions 16 through 40 compete for the final five scoring slots.
The selection score is the existing topic bonus minus the natural logarithm of the one-based hybrid rank.
If there is no usable topic similarity, this keeps the original twenty.

The reader restores hybrid order within the final batch before scoring because quantized model output can depend on batch composition.
It uses the original rank for the final score, so an item at position 40 retains that rank penalty even when promoted into the scoring batch.
It adds one point for a verified user opening with an English first-person pronoun.
That is a clue about who the discussion concerns and does not establish who performed an action.
Unscored results follow the scored candidates in their original order before the existing personal preference pass over positions 11 through 40.
The first hit stays fixed.

The rule applies to personal counts and timelines in local wide hybrid reranking with one citation per conversation and no role or time filter.
A request for five results can now read up to forty candidates, plus a lookahead when caching.
Both model passes remain bounded at twenty.
This can increase database work and displace evidence about a less common topic.

## Selection and limitations

We tried 3,240 combinations of scoring depth, opening similarity, first-person language, vector distance, past activity and original rank weight on the 237 development histories.
Scoring thirty candidates with a first-person preference gained three complete top-ten questions on the expanded index there but none on the 233 reserved histories.
We then compared 2,700 ways to choose a smaller scoring batch on development using saved scores.
We rescored the chosen batch with the actual model before replaying the database reader.
Both splits have been used in previous experiments.
These are exploratory retrieval results, with no evaluation of generated answers or abstention.

On the expanded index, choosing the final batch without the first-person preference recovered two complete top-ten questions on development and one on reserved.
The preference recovered one more on development.
The same preference had no net effect on complete hits at five.
This analysis used the actual rescored final batches.

## Cost and verification

The [timing pairs](../../results/conversation-ranking/pool-times.jsonl) use the first 34 personal event questions in file order with every user turn indexed.
We alternated which reader ran first and discarded two warmup pairs.
We timed five-result local PostgreSQL searches with precomputed query embeddings, fresh scoring and three additional workers on an Apple M4 Pro.
Both versions used the same warm q8 MiniLM model and ran two scoring passes per query.
The clock excludes embedding, transport and citation readback.
The previous median was 94.69 ms (range 76.04 to 164.37) and the new median was 95.92 ms (75.65 to 125.18).
The new reader was faster on 12 of 32 queries.
The small median difference is inconclusive.

Three PostgreSQL plans on ten million synthetic passages showed 40 indexed opening lookups each.
Each query used "how many" followed by track3, topic3 or ceramic and then "did I mention".
Those plans used stub scoring to isolate database work.
The quality runs used real scoring, cached q8 document embeddings and exact vector selection on each isolated history.
The reader checked the five-hit page against the twenty-hit page and verified 100,952 citation reads through exhaustion across both indexes and three configurations.

## Reproduce

Run the [wide replay commands](wide.md#reproduce) on the pinned cleaned LongMemEval-S input or run `node experiments/memory-bench/compare-wide.mjs` offline.
The previous reader is commit `871d1e8`.
The [opening](../../results/conversation-ranking/pool-opening.jsonl) and [expanded](../../results/conversation-ranking/pool-expanded.jsonl) records contain permutations of the original wide citations.
The comparator checks the complete candidate lists on replay, preserved first hit, five-slot limit, unchanged tail beyond forty and timing sample against the saved rankings.
