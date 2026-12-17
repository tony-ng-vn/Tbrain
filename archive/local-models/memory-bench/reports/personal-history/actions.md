# Recent actions in personal timeline questions

With every user turn indexed, local wide reranking found every required conversation in the first ten results on 467 of 470 cleaned LongMemEval-S questions.
This meets the numerical [half-error target](../README.md#the-first-measurable-gap) for this metric.
The [published GBrain wave B default](https://github.com/garrytan/gbrain-evals/blob/main/docs/benchmarks/2026-10-21-external-ideas-wave-b-results.md) missed six questions and this run missed three.
The systems were run separately, the histories have been reused and both new hits came from development.
This result does not establish a general advantage.

## Paired results

Each pair compares v0.87.0 with the updated reader on the same 470 histories.
Opening indexes the first user message and expanded indexes every user message.
The order changed on 32 questions per index.
The top five results stayed identical on every question.

| Index | Cutoff | All conversations | Any conversation | Session nDCG | All messages |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 5 | 446 / 446 | 464 / 464 | 0.95271 / 0.95271 | 269 / 269 |
| Expanded | 5 | 447 / 447 | 464 / 464 | 0.95600 / 0.95600 | 267 / 267 |
| Opening | 10 | 459 / 462 | 467 / 469 | 0.95826 / 0.95996 | 271 / 271 |
| Expanded | 10 | 465 / 467 | 468 / 469 | 0.96303 / 0.96405 | 267 / 267 |
| Opening | 20 | 468 / 468 | 470 / 470 | 0.96122 / 0.96168 | 272 / 272 |
| Expanded | 20 | 468 / 469 | 469 / 469 | 0.96403 / 0.96460 | 268 / 268 |
| Opening | 40 | 468 / 468 | 470 / 470 | 0.96122 / 0.96168 | 272 / 272 |
| Expanded | 40 | 470 / 470 | 470 / 470 | 0.96470 / 0.96503 | 268 / 268 |

Neither index lost any previously complete conversation or message hits at these cutoffs.
The paired 95% bootstrap intervals for complete top-ten gains were 0 to 7 questions on opening and 0 to 5 on expanded.
These intervals omit the effects of tuning.
Reserved coverage at ten stayed at 230 of 233 on opening and 231 of 233 on expanded.
Reserved nDCG at ten fell from 0.97081 to 0.97077 on opening and from 0.97031 to 0.97020 on expanded.

The expanded index needs 15 more complete top-five hits to reach 462.
Of the 23 misses, 17 already have all their conversations within ten, three require six results, and three need results at ranks 12, 19 or 30.
Any-hit coverage still needs six gains at five and one at ten.
Session nDCG at ten is below the 0.98470 target.
Retrieving a relevant conversation can still leave out the supporting message.

## How the ranking changes

A reply about training shoes may omit the race the user just finished.
For personal questions containing the English word "ago", the reader looks for recent first-person action reports in the opening user message, such as "we just finished" or "I've just bought".
It adds 1.5 points to matching conversations below the first five and sorts that part of the scored list again.
It preserves the first five results, the original citations and the [same twenty scoring slots](../conversation-ranking/pool.md).
The existing ordering pass over positions 11 through 40 still runs afterward.
No new database query, model call or date field is involved.

This applies only to local wide hybrid reranking with one citation per conversation and eligible user openings.
The rule is a weak language signal.
It can promote an unrelated action, mistake a quotation for a report or miss less common verbs and other languages.
It cannot establish an event date or prove that the cited passage answers the question.

## Selection and limits

On 237 development histories we compared 70 ways to favor a conversation dated near the interval in the question.
None improved complete expanded-index coverage at ten.
Some answers require conversations from several different dates.
We then tried 504 combinations of question scope, text source, English wording clues and weights on saved scores, and repeated them with the first five results protected.
One promising unprotected rule lost a previously complete top-five hit on each index.
Several protected variants tied on complete coverage.
We checked three candidates on the 233 reserved histories, including a broader action rule that lost a complete opening-index hit.
We chose a narrow recent-action pattern at the lowest tested weight that recovered all three development gains on the opening index.
We excluded "I just need" from regular past tense matches and allowed typographic apostrophes before the full replay.
Both splits have been inspected during tuning and earlier experiments.
Neither is an independent test.

## Reproduction

Run the [wide replay](../conversation-ranking/wide.md#reproduce) against the pinned cleaned LongMemEval-S release or run `node experiments/memory-bench/compare-wide.mjs` offline.
The [opening](../../results/personal-history/actions-opening.jsonl) and [expanded](../../results/personal-history/actions-expanded.jsonl) files contain only question identifiers and permutations of the earlier wide results.
The comparator checks the entire citation lists on replay, rejects changes to the first five results and prints numerical targets from the external ledger.
The previous reader is commit `985c792`.
The replay uses cached q8 document embeddings, exact vector selection in isolated PostgreSQL histories and local MiniLM reranking with three additional workers.
It checks pagination and verifies 100,952 citation reads across both indexes and three reader configurations.
It excludes the 30 abstention questions and measures retrieval only.
It does not measure answer quality, performance on a large approximate index or end-to-end latency.
