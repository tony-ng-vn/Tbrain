# Recovering opening messages in later results

With every user turn indexed, Tbrain returned all supporting messages within fifty results on 463 of 470 cleaned LongMemEval-S questions (98.51%).
That is three more complete hits than [v0.95.0](personal-tail.md).
The [published comparison](../passages/neighbors.md) reports 99.15% for Attemory.
Halving the error implied by that rounded percentage requires 469 complete hits, six beyond this result.
We did not rerun the competing system.

## Paired results

The opening index embeds only the first user turn in each conversation.
The expanded index embeds every user turn.
Each pair gives the previous and updated counts.

| Index | Complete at 50 | At least one at 50 | Development (237) | Reserved (233) | Gains / losses |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 441 / 441 | 461 / 461 | 220 / 220 | 221 / 221 | 0 / 0 |
| Expanded | 460 / 463 | 466 / 467 | 230 / 233 | 230 / 230 | 3 / 0 |

Two multi-session questions and one temporal question gained complete coverage, all on development.
The paired 95% bootstrap interval spans zero to seven additional complete hits over 10,000 resamples.
It excludes the effects of choosing the rule on familiar data.
The reserved results provide no evidence of improvement.

The first forty positions were identical in all 940 comparisons.
The reader verified 23,036 citations with the opening index and 23,447 with the expanded index.
In the expanded run, 260 questions changed within fifty results.
Of 683 new citations, three carried supporting labels.
None of the 669 citations displaced at fifty carried such a label.
This is a small gain for a sizable change in later results.
Among the seven remaining misses, four have all required messages in the prior candidate lists and three lack at least one there.

## Intermediate cutoffs

Two development questions needed more results to reach complete coverage.
They moved from 45 and 47 to 48.
The three new complete hits required 46, 47 and 48 results.
The table shows expanded-index counts for all cutoffs with a gain or loss.

| Results | Previous | Updated | Gains | Losses |
| ---: | ---: | ---: | ---: | ---: |
| 45 | 454 | 453 | 0 | 1 |
| 46 | 454 | 454 | 1 | 1 |
| 47 | 456 | 456 | 2 | 2 |
| 48 | 458 | 461 | 3 | 0 |
| 49 | 458 | 461 | 3 | 0 |
| 50 | 460 | 463 | 3 | 0 |

## When an opening qualifies

Someone may describe a purchase at the start of a conversation, then discuss its details without repeating the purchase.
On a personal history question, a strong match later in the conversation can help find that first report.
The later turn supports the relevance of the conversation.
It does not establish that the event happened.

The [existing personal history rules](personal-tail.md#how-later-results-compete) still decide when this preference applies.
The local hybrid reader needs reranking enabled, a cap above five and at least forty ordinary results.
It reuses the same filtered vector scan and only considers conversations already in the ranking.
A conversation with a free citation slot can contribute one additional opening if all of the following hold.

- The opening is a verified user message at offset zero and is absent from the ordinary results.
- Its cosine similarity is at least 0.35 and below 0.45.
- A different turn in that conversation meets the usual 0.45 threshold.
- Both messages pass the visibility, source, time and role filters.

In the cost units used by [multi-message retrieval](../passages/neighbors.md), the opening competes like a second citation delayed ten positions.
It receives the same user-opening preference as existing matches and loses exact ties to them.
It cannot enter the model window or displace an earlier match from the full paginated list.
It can push a relevant reply beyond a caller's result limit.
The second match requirement rules out changes with just one indexed message per conversation.

## Measurement limits

Both runs used cleaned LongMemEval-S with 237 development and 233 reserved questions, excluding thirty abstentions.
We counted a complete hit only when the reader returned every labeled supporting message, including replies, within fifty results.
We compared the same histories and local models with a cap of twelve messages per conversation.
We reused cached q8 document embeddings, ranked each isolated history with exact vector scans and verified returned text, role and conversation identity.
The [prior comparison](personal-tail.md) describes the baseline.

We tested several similarity cutoffs and ranking penalties on saved candidates.
Earlier attempts to include weak neighbors without another match lost complete hits.
Both splits have informed development, so these results need independent replication.
Exact scans on small histories cannot establish coverage on an approximate index.
This comparison measures message retrieval and excludes generated answers.

## Timing check

We compared the third page against v0.95.0 on ten million synthetic passages using the [same queries and database setup](personal-tail.md#timing-check).
We alternated order for four warmup pairs and 100 measured pairs per query with local PostgreSQL, a fixed vector, no model inference and no application ranking cache.
Each pair of times gives the previous and updated milliseconds.
The median averages the middle two observations, and p95 and p99 use nearest ranks.

| Terms | Total hits | Median | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| Eight mixed terms | 74 | 13.01 / 13.44 | 13.46 / 13.94 | 13.65 / 14.01 |
| Twenty overlapping terms | 155 | 19.45 / 19.96 | 20.37 / 20.89 | 20.82 / 21.48 |

The first implementation added about four milliseconds per median read.
Separating candidate selection from the role checks reduced query planning work.
The final version still added about half a millisecond to each median.
Both queries returned unchanged IDs in the same order, so these timings measure overhead when no new opening qualifies.
They do not estimate end-to-end latency when an opening is added.

## Reproduce

Use commit `1d104e2` for the live commands below.
Use [the age and spending comparison](quantities.md#reproduce) to verify the current order.

Use the [pinned file and loopback database](../README.md#how-to-run-it) and [local reranking setup](../passages/deep-messages.md#method-and-limitations).
Run the first command to score the saved results offline.
The remaining commands compare two fresh replays against every saved result.

```sh
node experiments/memory-bench/compare-later-openings.mjs
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank --deep > "$dir/opening.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --deep > "$dir/expanded.jsonl"
node experiments/memory-bench/compare-later-openings.mjs "$dir/opening.jsonl" "$dir/expanded.jsonl"
```

The [saved changes](../../results/personal-history/later-openings.jsonl) store the results after forty for each changed question.
The comparator checks the order of retained messages, the cutoff, uniqueness and the per-conversation cap.
It rejects any difference in either live replay, including earlier positions.
