# Ranking conversations for personal counts

Local wide reranking now retrieves every required conversation in the top five for 451 of 470 cleaned LongMemEval-S questions with all user turns indexed.
This leaves 11 to reach the [half-error target](../README.md#the-first-measurable-gap) of 462.
Complete coverage at ten remains 467 of 470.
In the 19 remaining misses at five, 13 have all the required conversations in the first ten, three require six conversations and three need a result ranked 12th or lower.

## Results against v0.88.0

Opening indexes the first user message and expanded indexes every user message.
The order changed for 81 questions on opening and 76 on expanded.

| Index | Cutoff | All conversations | Any conversation | Session nDCG | All messages | Message nDCG |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Opening | 5 | 446 / 449 | 464 / 464 | 0.95271 / 0.95475 | 269 / 269 | 0.70212 / 0.70220 |
| Expanded | 5 | 447 / 451 | 464 / 464 | 0.95600 / 0.95819 | 267 / 267 | 0.70346 / 0.70346 |
| Opening | 10 | 462 / 462 | 469 / 469 | 0.95996 / 0.96041 | 271 / 271 | 0.70276 / 0.70283 |
| Expanded | 10 | 467 / 467 | 469 / 469 | 0.96405 / 0.96457 | 267 / 267 | 0.70371 / 0.70371 |

Both indexes gained two complete top-five questions on 237 development histories.
On 233 reserved histories, opening gained one and expanded gained two.
Neither index lost a previously complete top-five question.
The paired 95% bootstrap intervals were 0 to 7 additional questions on opening and 1 to 8 on expanded.
Both reserved intervals included zero.
These intervals omit the effects of tuning.

We also checked cutoffs two, three and four.
One additional question on opening had at least one required conversation at four.
All other any-conversation, all-conversation and all-message outcomes at these three cutoffs stayed unchanged.
Exact supporting messages remain a separate retrieval problem.
An answer may still lack its evidence even when all relevant conversations are present.

## Why change the first five?

An answer to a count question may require several conversations.
A selected passage might be an assistant's reply even when the user described an event in the opening message.
The [previous reader](actions.md) could rank a less relevant conversation higher because its selected passage was a first-person report.

For a personal question containing "how many" or "total" without "ago", first select the same ten conversations.
If at least one has a positive [topic bonus](../conversation-ranking/similarity.md), remove the speaker and past-event bonuses for the selected citations within that ten.
Raise the weight on opening similarity above 0.50 from 12 to 20 within the same set.
Take the five highest scores, keeping the first result fixed.
Return those five in their previous order, then the remaining five in their previous order.
No candidate can enter from position eleven or later.

This only affects local wide hybrid reranking with one citation per conversation and eligible opening vectors.
It adds no database queries, model passes or indexes.
If one topic dominates, relevant conversations about a different topic may move lower.
A question containing "ago" keeps the previous timeline ordering, even when it asks for a count.

## Method and limitations

We tested 6,840 combinations of query scope, topic or wording signal, weight, similarity threshold, citation preference and rank influence on saved development scores.
We inspected two rules and their combinations on the reserved histories.
One alternative used the closest match among five openings when the opening model scores were low.
That rule would have required an additional similarity statistic and reduced reserved opening-index nDCG at ten.
We chose the count rule using the existing mean similarity and checked the effect of excluding "ago" and requiring positive topic evidence.
We then compared six ways to protect earlier positions or limit movement within the ten.
Sorting all ten by the count score gained four complete expanded hits at five but lost an any-hit at three.
It also lowered exact-message nDCG at five from 0.70346 to 0.70292.
Preserving the relative order in each group of five kept all four gains and avoided both losses.
The tradeoff was a smaller increase in session nDCG at five, from 0.95600 to 0.95819 instead of 0.95883.
The reported results use the real reader.
Both splits have been reused, so the reserved histories do not constitute independent validation.

The [wide replay](../conversation-ranking/wide.md#reproduce) uses the pinned cleaned LongMemEval-S histories, excluding 30 abstention questions.
The test uses local PostgreSQL with exact vector selection per history, cached q8 document embeddings and local MiniLM reranking with three additional workers.
It checks citation readback and compares short and long pages.
It does not establish answer quality or approximate-index performance at scale.

Run `node experiments/memory-bench/compare-wide.mjs` offline to compare the [opening](../../results/personal-history/counts-opening.jsonl) and [expanded](../../results/personal-history/counts-expanded.jsonl) permutations with commit `877a93c`.
The comparator checks that the entire suffix after ten stays fixed, which also protects top-ten membership because each ordering is a full permutation.
Providing both replay files additionally checks the queries' full lists of selected citations.
Use commit `5d723f3` for those replays or [compare current rankings](timeline.md#reproduce).
