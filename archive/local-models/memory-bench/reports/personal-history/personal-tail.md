# Later results for personal history questions

With every user message indexed, complete supporting-message coverage at fifty rose from 456 to 460 of 470 cleaned LongMemEval-S questions (97.87%).
The [published comparison](../passages/neighbors.md) reports 99.15% at fifty for Attemory.
Halving the reported error requires 469 complete hits, leaving a gap of nine.
The other system was not rerun.

## Paired results

Both readers used the same local hybrid search, a cap of twelve messages per conversation and up to fifty results.
The opening index embeds only the first user turn per conversation.
The expanded index embeds every user turn.
The control is [v0.94.0](../passages/deep-messages.md).
Each pair gives the previous and updated counts.
A complete hit requires every labeled supporting message among the results, including assistant replies.

| Index | Complete at 50 | At least one at 50 | Development (237) | Reserved (233) | Gains / losses |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 441 / 441 | 461 / 461 | 220 / 220 | 221 / 221 | 0 / 0 |
| Expanded | 456 / 460 | 465 / 466 | 226 / 230 | 230 / 230 | 4 / 0 |

The expanded run gained one multi-session and three temporal questions, all from development.
The paired 95% bootstrap interval was 1 to 8 additional complete hits across 10,000 resamples.
No complete hits were lost.
The four gains on familiar questions do not establish a general advantage.
Of the ten remaining misses, six lack at least one message in the candidate pool and four have all required messages available but outside the first fifty.
The latter breakdown uses saved candidate lists from the same exact scans.

The first forty results stayed identical across both replays.
Later results changed for 263 opening and 296 expanded questions.
Of those, 205 and 284 respectively changed which messages appeared within fifty.
The live reader checked 23,036 and 23,433 citations against the source conversation, role and text.
The setup excludes thirty abstentions and does not measure generated answers.

## How later results compete

For personal counts, timelines and questions containing "did I" or "did we", local hybrid reranking with a per-conversation cap above five can change the order after position forty.
The database ranks the same candidates and keeps the entire first forty in their existing order.
For later results it divides the existing cost by two for an opening user message and by 1.5 for another user message.
Lower cost comes first, with ties resolved by the previous position.
The new ranking uses only the speaker and starting offset of an eligible candidate.
It does not extend the model window, override any filter or retrieve another opening passage.
The cache key records whether the question qualifies even on pages beyond the model window.

A first-person report may be useful when a reply repeats the topic without mentioning the actual event.
The rule can also move an important assistant response lower.
The English cues can misread intent and never assign an event date.

## Selection and limitations

We examined development misses and tried weighting conversation rank, position within a conversation, speaker, opening and vector matches.
A general preference for user messages on personal questions lost one complete reserved hit per index.
Adding weaker vector neighbors also displaced relevant evidence.
We narrowed the scope to questions about past activity and kept the original candidate set.
Both splits informed selection, so the paired intervals omit selection effects and the reserved data cannot independently validate the rule.

## Timing check

On ten million synthetic passages, we compared the third page with v0.94.0 using a fixed query vector and no score model inference.
Each query used a prefix of "When did I buy", a cap of twelve, local PostgreSQL in a read-only transaction and pages of twenty without the application ranking cache.
After two warmup pairs we alternated execution order for 22 measured pairs per query.

| Terms | Hits across all pages | Previous median | Updated median |
| --- | ---: | ---: | ---: |
| case1, case2, case3, case6, case8, case9, track1, track2 | 74 | 13.56 ms | 14.13 ms |
| case1 through case20 | 155 | 20.62 ms | 21.06 ms |

These medians use the middle two observations rounded to hundredths of a millisecond.
The full lists on these two queries retained the same IDs and order.
The measurements capture added database work on this fixture during benchmark replays.
They do not predict end-to-end latency or demonstrate retrieval gains.

## Reproduce

Use commit `ca410a1` for these live reader commands.
Use [the age and spending comparison](quantities.md#reproduce) to verify the current order.

Use the [pinned input and loopback database](../README.md#how-to-run-it) and the [same local embedding and reranking setup](../passages/deep-messages.md#method-and-limitations).
The first command reads the stored results offline.
The remaining commands check live replays against the saved results.

```sh
node experiments/memory-bench/compare-personal-tail.mjs
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank --deep > "$dir/history-opening.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --deep > "$dir/history-expanded.jsonl"
node experiments/memory-bench/compare-personal-tail.mjs "$dir/history-opening.jsonl" "$dir/history-expanded.jsonl"
```

The [stored changes](../../results/personal-history/personal-tail.jsonl) contain only replacement positions after forty for changed questions.
The comparator reconstructs every list, checks caps and uniqueness and rejects changes to earlier positions or list lengths in either live replay.
