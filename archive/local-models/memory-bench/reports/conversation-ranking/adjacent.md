# Nearby search terms in local blend mode

On 1,978 LoCoMo questions, v0.91.0 retrieved a relevant conversation first 1,510 times, up from 1,482 in v0.90.0.
There were 63 gains and 35 losses.
Both versions used the same candidate conversations and citation choices.

## LoCoMo

Scores are percentages.
Intervals are paired changes in percentage points against v0.90.0.
The published column comes from [Table 4, e5-large-v2 with BM25](https://arxiv.org/html/2606.04194v1#S7).
The targets halve the remaining error in each published score.

| Metric | v0.90.0 | v0.91.0 | Paired interval | Published | Target |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hit at 1 | 74.92 | 76.34 | 0.39 to 2.51 | 75.20 | 87.60 |
| Recall at 3 | 84.95 | 85.60 | 0.26 to 1.06 | 84.60 | 92.30 |
| Recall at 5 | 89.39 | 89.80 | -0.05 to 0.81 | 89.40 | 94.70 |
| Reciprocal rank | 83.30 | 84.21 | 0.39 to 1.50 | 83.50 | 91.75 |
| nDCG at 5 | 82.74 | 83.60 | 0.41 to 1.36 | 82.90 | 91.45 |

All five measures increased on both splits.
The first six conversations gained 15 first hits on 1,154 questions.
The last four gained 13 on 824, rising from 72.82% to 74.39%.
The overall interval for recall at five includes zero.
The five point estimates exceed the published values, but we did not rerun the other reader or reproduce its leave-one-conversation-out tuning.
None reaches the half-error target.

## LongMemEval-S

Across 470 cleaned non-abstention questions, 18 rankings changed on each index.
No question gained or lost complete session coverage at five or ten with or without MiniLM.
With all user messages indexed and MiniLM on, complete coverage held at 450 of 470 at five and 467 of 470 at ten.
Session nDCG at ten held at 0.97036.
The [targets](../README.md#the-first-measurable-gap) are 462, 467 and 0.98470 respectively.

With only opening messages indexed and MiniLM off, session nDCG at ten fell from 0.95261 to 0.95183.
With MiniLM on, it held at 0.96297.
On this index the first citation matched a supporting message on 318 questions, up from 317.
Complete message coverage at five and ten was unchanged on both indexes.
We verified 19,780 citation reads on LoCoMo and 115,803 on LongMemEval.

## What the reader does

A match for "concert" beside a match for "violin" is a stronger clue than the two words appearing many turns apart.
For general questions with at least two search terms, the reader now scores each matching passage alone and with its preceding match when the gap is zero to two characters.
The gap uses offsets in the original source, so hiding intervening text does not collapse the distance.
This is a proximity test.
An archive with longer separators can miss adjacent turns, and nearby terms can refer to different events.

Only the forty keyword candidates and their already eligible matches participate.
Sum the existing rarity weights for distinct terms in a window, counting a repeated term once.
Divide by one plus the sum of the passage vocabulary sizes divided by 1,000.
Keep the best window per conversation, assigning zero to candidates outside the keyword list.
Standardize these scores over the full union.
Use 60% of that signal and 40% of the original standardized keyword score, then add the [original similarity contribution](blend.md#what-changes).
If the window scores have no meaningful spread, keep the original blend.
No additional embedding or reranking calls are needed.

Personal questions, requests for past advice and recognized shared discussions keep their previous scoring.
This preserves the speaker preferences for those queries.
The reader keeps the wide reader's choice of a single citation.
That passage alone may omit a clue from the neighboring passage.

## Evaluation

We used the [same questions, splits, local models, deterministic identifiers and citation checks](blend.md#study-design) as v0.90.0.
We first tried rewarding agreement on a citation and changing term weights.
Then we tested different window sizes and how much to discount repeated terms.
The final development sweep compared 252 combinations of repeat discounts, length divisors, query types and mixing weights on the first six LoCoMo conversations and 237 LongMemEval histories.
The narrower rule tied the version that also changed shared discussions on the development objective.
We checked the last four conversations and 233 reserved histories after choosing the rule.
These histories have appeared in earlier experiments.
The paired 95% intervals resample ten whole conversations 4,000 times and omit model selection effects.
Neither benchmark measures generated answers or abstention safety.

## Local cost

The [timings](../../results/conversation-ranking/adjacent-times.jsonl) compare the two versions of blend on the [ten-million-passage synthetic archive](../runtime/scale.md).
Both readers used the same local PostgreSQL 17 connection, 64 MB work memory and a precomputed q8 Nomic vector for each query.
Each search requested twenty results without reranking or a result cache.
The measurement excludes query embedding, transport to a client and citation readback.
For iteration i from 0 through 15 use n = 3 + 17i.
Pair trackN with caseN, topicN or ceramic, replacing N with n.
Alternate which version runs first and reverse the order in a second round.
Exclude the first two pairs per round and family.
The synthetic passages have large gaps, so this measures the cost of checking proximity without joining neighboring passages.

| Second term | Pairs | v0.90.0 median / p95 ms | v0.91.0 median / p95 ms | v0.91.0 faster |
| --- | ---: | ---: | ---: | ---: |
| caseN | 28 | 15.61 / 133.80 | 18.86 / 131.15 | 14 |
| topicN | 28 | 42.10 / 234.46 | 46.38 / 324.03 | 7 |
| ceramic | 28 | 238.95 / 270.86 | 242.22 / 300.05 | 7 |

All 96 pairs returned twenty distinct conversations per reader.
The median increased by 3.25 to 4.28 ms across these families.
Percentiles use nearest ranks.
The small sample and cache effects make the tail estimates uncertain.

## Reproduction

Run `node experiments/memory-bench/compare-adjacent.mjs` for the offline report.
For the live comparison below, use commit `5d723f3`.
See [the timeline replay](../personal-history/timeline.md#reproduce) for the current reranked orders.
The [LoCoMo](../../results/conversation-ranking/adjacent-locomo.jsonl), [opening](../../results/conversation-ranking/adjacent-opening.jsonl) and [expanded](../../results/conversation-ranking/adjacent-expanded.jsonl) files store only changed permutations relative to v0.90.0.
Each permutation indexes the original wide citation list.
For a live replay use the [same database, inputs and three reader commands](blend.md#reproduction) on this version, then replace the last comparison command with the following.

```sh
node experiments/memory-bench/compare-adjacent.mjs "$dir/locomo.jsonl" "$dir/opening.jsonl" "$dir/expanded.jsonl"
```
