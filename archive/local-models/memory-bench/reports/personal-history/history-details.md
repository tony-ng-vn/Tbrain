# Amounts and relative time clues in later results

On cleaned LongMemEval-S, local hybrid reranking with every user message indexed returned all supporting messages within fifty results on 465 of 470 questions (98.94%).
That is two more than [v0.96.0](later-openings.md).
The [published comparison](../passages/neighbors.md) reports 99.15% for Attemory.
Halving the error implied by that rounded figure requires 469 hits, four beyond the current result.
We did not run the competing system.

## Paired results

Each pair compares v0.96.0 with the updated reader on the same questions.
The opening index embeds only the first user message per conversation.
The expanded index embeds every user message.

| Index | Complete at 50 | At least one at 50 | Development (237) | Reserved (233) | Gains / losses |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 441 / 442 | 461 / 461 | 220 / 220 | 221 / 222 | 1 / 0 |
| Expanded | 463 / 465 | 467 / 468 | 233 / 235 | 230 / 230 | 2 / 0 |

The first forty citations stayed identical on all 940 comparisons.
The reader checked 23,036 citations with the opening index and 23,447 with the expanded index.
The following rows separate the two changes at fifty results.
A money question takes only the amount preference, even if it mentions time.

| Index | Rule | Rankings changed | Lists with different members | New citations | Complete gains / losses |
| --- | --- | ---: | ---: | ---: | ---: |
| Opening | Amount | 12 | 9 | 12 | 1 / 0 |
| Opening | Timeline | 0 | 0 | 0 | 0 / 0 |
| Expanded | Amount | 16 | 14 | 27 | 1 / 0 |
| Expanded | Timeline | 5 | 5 | 5 | 1 / 0 |

No supporting label was lost at fifty in either index.
On the expanded index, one reserved question moved from 41 to 42 results for complete coverage and another moved from 42 to 41.
No other cutoff between forty and fifty lost a complete hit.
The two development gains needed 46 and 49 results.
Of the five expanded misses, three had every required message in the saved original candidate lists, and two lacked at least one.

## Selection and limits

We examined development misses and tested general first-person and date preferences, similarity cutoffs and ranking costs on saved candidates.
Broader preferences sometimes crowded out supporting messages.
We checked the more selective rules on the reused reserved questions.
The paired 95% bootstrap intervals across 10,000 resamples were zero to three additional complete hits for the opening index and zero to five for the expanded index.
Both include zero and omit the effect of choosing rules on familiar data.

The two live replays used local MiniLM reranking, cached Nomic q8 document embeddings, exact vector scans within each isolated history and a cap of twelve messages per conversation.
We checked each citation against its source identity, role and text.
A complete hit requires every supporting message including assistant replies.
This test excludes thirty abstentions and does not measure generated answers, large-index approximate recall or an independent sample.

## Which messages qualify

Both rules apply after forty results in local hybrid search with reranking and a per-conversation cap above five.
They use the [existing personal history gate](personal-tail.md#how-later-results-compete) and check at most the first 700 characters of a passage.
The preference is part of the ranking cache key even on pages beyond the scoring window.

For money questions, a user can give an amount and a reply may repeat or clarify it.
The reader halves the ranking cost of an existing candidate with a currency figure from either speaker.
It looks for a dollar, pound or euro sign before digits or a number followed by dollars, euros, USD, EUR or GBP.
The question must contain a money clue such as "price" or a phrase such as "how much did I earn".
A bare "how much" can also ask about duration or distance.
A quoted price, a hypothetical amount or an assistant's suggestion may match even if no money changed hands.

For other timeline questions, a conversation may start with a plan and later report what actually happened.
A follow-up can use the [additional context slot](later-openings.md#when-an-opening-qualifies) when an extra opening does not qualify.
It needs a verified user role, a relative time clue such as "today" or "last week", and cosine similarity of at least 0.40 and below 0.45.
A different turn in the same ranked conversation must still meet the ordinary 0.45 threshold.
Both turns must pass the source, role, visibility and time filters.
An eligible opening still takes precedence even when its similarity is lower.
If multiple follow-ups qualify, the closest one wins, with ID breaking ties.
The reader uses the existing non-opening user weight.
It never converts the language cue into an event date.

## Timing check

We used the [same ten-million-passage setup](later-openings.md#timing-check), with four warmup pairs and 100 measured pairs per query in alternating order.
The prefixes were "When did I buy" and "How much money did I spend on".
The terms were [the same mixed and overlapping sets](personal-tail.md#timing-check).
Each pair compares v0.96.0 with the updated reader in milliseconds.

| Question and terms | Hits | Median | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| Timeline, mixed | 74 | 12.86 / 12.93 | 13.43 / 13.65 | 13.58 / 13.83 |
| Timeline, overlapping | 155 | 18.88 / 19.03 | 20.13 / 20.26 | 20.50 / 20.68 |
| Money, mixed | 74 | 14.28 / 14.40 | 14.77 / 14.94 | 15.08 / 15.03 |
| Money, overlapping | 155 | 20.33 / 20.41 | 21.50 / 21.59 | 21.90 / 21.84 |

These third-page timings use a fixed vector and omit model inference and the application ranking cache.
The complete lists kept the same IDs and order on all four queries.
The measurements estimate overhead on these synthetic queries and cannot predict end-to-end latency on other data.

## Reproduce

Use commit `40aa8fb` for the live commands below.
Use [the age and spending comparison](quantities.md#reproduce) to verify the current order.

Use the [pinned file and loopback database](../README.md#how-to-run-it) and [local reranking setup](../passages/deep-messages.md#method-and-limitations).
The first command scores the stored results offline.
The remaining commands compare both live replays against every saved result.

```sh
node experiments/memory-bench/compare-history-details.mjs
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank --deep > "$dir/detail-opening.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --deep > "$dir/detail-expanded.jsonl"
node experiments/memory-bench/compare-history-details.mjs "$dir/detail-opening.jsonl" "$dir/detail-expanded.jsonl"
```

The [saved changes](../../results/personal-history/history-details.jsonl) contain only the affected positions after forty and the applicable rule for each changed ranking.
The comparator checks both complete replays, uniqueness, conversation caps, and that a timeline insertion preserves the order of existing hits.
