# Finding related conversations with existing embeddings

On cleaned LongMemEval-S, local wide reranking now returns every supporting conversation in the first five results for 446 of 470 questions under both indexing budgets.
With all user turns indexed, four additional questions succeeded at five and four at ten, with no complete losses at either cutoff.
Exact supporting message coverage stayed flat.
The expanded reader remains 16 questions short of the [half-error target](../README.md#the-first-measurable-gap) at five and six short at ten.

## Paired results

Each pair compares v0.85.0 with the updated reader.
Opening indexes the first user message, and expanded indexes every user message.
Gains and losses refer to questions with all required conversations at the cutoff.

| Index | Cutoff | All conversations | Gains / losses | Any conversation | Session nDCG | All messages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Opening | 5 | 440 / 446 | 7 / 1 | 463 / 464 | 0.94902 / 0.95250 | 269 / 269 |
| Expanded | 5 | 442 / 446 | 4 / 0 | 464 / 464 | 0.95235 / 0.95501 | 267 / 267 |
| Opening | 10 | 457 / 459 | 2 / 0 | 467 / 467 | 0.95593 / 0.95784 | 271 / 271 |
| Expanded | 10 | 457 / 461 | 4 / 0 | 468 / 468 | 0.95826 / 0.96095 | 267 / 267 |
| Opening | 20 | 463 / 465 | 2 / 0 | 470 / 470 | 0.95835 / 0.96035 | 271 / 271 |
| Expanded | 20 | 466 / 466 | 0 / 0 | 468 / 469 | 0.96064 / 0.96245 | 267 / 267 |
| Opening | 40 | 468 / 468 | 0 / 0 | 470 / 470 | 0.95933 / 0.96087 | 272 / 272 |
| Expanded | 40 | 470 / 470 | 0 / 0 | 470 / 470 | 0.96201 / 0.96360 | 268 / 268 |

The opening index gained four complete questions at five on development.
On reserved it gained three and lost one, including a loss on exact messages balanced by one development gain.
The expanded index gained three on development and one on reserved.
With 10,000 paired bootstrap resamples, the 95% intervals for net change at five were 1 to 12 and 1 to 8 questions respectively.
On reserved alone those intervals were -2 to 6 and 0 to 3.
They omit the effect of selecting the rule.

## The ranking rule

A question about several events can use different words from the conversations describing them.
For example, a question about furniture can require both a conversation about a couch and one about a coffee table.
The updated reader compares the subject of each conversation with the subjects of the first five hybrid results before reranking.

This runs only on [wide searches that already score opening messages](openings.md).
It uses the same role and visibility checks and limits the calculation to the first twenty candidates.
PostgreSQL averages the cosine similarities between an opening and other eligible openings among the first five.
It excludes the candidate itself and skips missing and zero vectors.
The reader needs at least two valid comparisons.
It adds 12 times the part of the mean above 0.50 to the existing score.
The first result stays fixed and the original citations are unchanged.
No vector leaves the database for this comparison.

The risk is that one topic can crowd out another.
For the question about ordering three sports events (`gpt4_e061b84f`), the opening index moved one required conversation from fourth to seventh.
All three were still present by ten.
The expanded index already missed that question at five and moved the same conversation from seventh to tenth.

## How we chose the rule

We evaluated 1,764 combinations on the 237 development questions.
These varied the comparison group, similarity threshold, weight and preference for past activity.
The chosen rule uses the original top five and adds no extra preference for past activity.
We then scored it on the 233 reserved questions and ran the local PostgreSQL reader on all 470 questions under each indexing budget.
Both splits have been reused in earlier experiments.
This is exploratory retrieval evidence and cannot establish performance on fresh archives, answer accuracy or abstention quality.

We also tried removing the second MiniLM pass to save time.
On development, keeping only the similarity adjustment in place of that pass lost two complete top-five questions on the opening index and five on the expanded index.
The updated reader keeps both passes.

## Cost and validation

The [timing pairs](../../results/conversation-ranking/similarity-times.jsonl) follow the [opening comparison](openings.md#cost-and-verification) on the same 34 expanded histories.
Both readers scored citations and openings with the same warm q8 MiniLM model and three workers, alternating execution order.
The timer covers one local five-hit search with a precomputed query embedding and fresh scoring, excluding transport and readback.
After two warmup pairs, the previous reader took 92.90 ms at the median (74.86 to 108.57) and the updated reader took 93.81 ms (75.85 to 107.52).
The updated reader was faster in 12 of 32 pairs.
The small observed difference is inconclusive.

On the ten-million-passage synthetic archive, PostgreSQL used the existing unique span index for 20 opening lookups on each of three query plans.
The queries prefixed track3, topic3 and ceramic with "how many".
These plans used stub scoring and establish only the database access pattern.
The quality runs used real scoring, exact vector selection within each isolated history and cached q8 document vectors.
The short pages matched the first five results on longer pages.
The reader verified 100,952 citations across both indexes and three search settings.

## Reproduce

Use commit `871d1e8` for this comparison or see [candidate selection](pool.md) for the current reader.
Use the [wide replay commands](wide.md#reproduce) for a live comparison or run `node experiments/memory-bench/compare-wide.mjs` to check the saved results.
The [opening](../../results/conversation-ranking/similarity-opening.jsonl) and [expanded](../../results/conversation-ranking/similarity-expanded.jsonl) records give zero-based permutations of the [original wide results](wide.md).
The comparator checks the candidate lists, shortlists and ordering boundaries and compares both versions against the same labels.
Use `0812c36` as the previous reader.
