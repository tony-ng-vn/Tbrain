# Comparing the order of events

On cleaned LongMemEval-S, Tbrain retrieved every supporting message within five results on 384 of 470 questions (81.70%) when indexing conversation openings, and 382 (81.28%) when indexing all user messages.
The opening result matches the rounded figure in the [published comparison](discussions.md).
The target of 427 requires 43 more complete hits on the opening index and 45 on the expanded index.
We did not rerun the other system.

## Paired results

We compared v0.97.0 with the duration preference on 470 questions under each of four configurations.
The opening index embeds only the first user message in a conversation.
The expanded index embeds every user message.
Both caps, five and twelve messages per conversation, produced the same changes in the first five results.
Each pair compares the previous and updated counts or scores.

| Index | Changed lists | Complete at 5 | Gains / losses | All sessions at 5 | Message nDCG at 5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 6 | 381 / 384 | 3 / 0 | 423 / 424 | 0.81508 / 0.81653 |
| Expanded | 9 | 378 / 382 | 4 / 0 | 425 / 426 | 0.79394 / 0.79567 |

| Index | Development (237) | Reserved (233) | Paired 95% interval for overall change |
| --- | ---: | ---: | ---: |
| Opening | 189 / 192 | 192 / 192 | 0 to 7 questions |
| Expanded | 193 / 197 | 185 / 185 | 1 to 8 questions |

All gains were temporal reasoning questions on development.
The reserved split provides no evidence of a general improvement.
At least one supporting message appeared in the first five for the same 443 opening and 445 expanded questions as before.
No complete hits were lost at any cutoff from four through nine.
The first three positions, the set of ten messages and the order after ten remained fixed.
At a cap of twelve, complete coverage at fifty stayed at 442 and 465 respectively.

The reader checked conversation identity, role and text for each citation.
It checked 22,879 and 23,373 citations at a cap of five and 23,036 and 23,447 at a cap of twelve.

## Why five results remain difficult

A complete hit requires every labeled user and assistant message among five results.
Six questions require more than five supporting messages and cannot fit.
For each returned list we computed the best possible count if an oracle knew every supporting label and could choose any five messages within the specified prefix.
The protected column limits the choice to positions four and five in the first ten and keeps all previously represented conversations.
These are diagnostic ceilings, never scores achieved by the reader.

| Index | Protected ten | Any five of ten | Of twenty | Of forty | Of fifty at cap 5 | Of fifty at cap 12 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Opening | 395 | 410 | 424 | 427 | 430 | 437 |
| Expanded | 399 | 407 | 420 | 431 | 438 | 459 |

Even a perfect choice from the first twenty returned messages falls short of 427 on both indexes.
The expanded reader with a cap of twelve has the most headroom among fifty.
Reaching the target with these lists requires bringing additional candidates into contention earlier.
These prefixes describe returned lists after ranking.
The model itself scores up to twenty messages before the later personal ranking pass.

## How the reader chooses

Questions such as "Which came first, the repair or the trip?" may need a follow-up mentioning a duration.
With multiple citations allowed, local hybrid reranking looks for "or" alongside an ordering cue such as "before", "after" or "first".
Recognized advice and shared discussion questions skip this rule.
The [existing count preference](count-messages.md) takes precedence for "how many" and "total".

Only positions four through ten compete for the next two slots.
A user message with a duration in the first 700 characters has priority over a message without one.
Examples include "two months" and "15 minutes".
The reader keeps the order within each group and skips the change if it would lose any conversation from the first five.
No new passage is retrieved or sent to the model.
A duration may refer to a plan, a hypothetical or an unrelated event.
The reader never assigns a date from this clue.

## Measurement limits

We examined development misses, then compared time expressions, past actions, side remarks, numbers and durations.
Promoting durations on general count questions lost a complete development hit.
Promoting them on broader ordering questions displaced some supporting messages.
We kept the comparison-specific rule and checked it on the reused reserved split.
The paired 95% intervals use 10,000 resamples and omit selection effects.

The four live runs used exact vector scans within isolated histories, cached Nomic q8 document embeddings and local MiniLM scores.
They exclude thirty abstentions and do not measure answer generation.
We then optimized the ranking step to check each excerpt once.
We compared that step with its initial implementation on saved model scores for every question eligible for the count or ordering branches, including unchanged rankings.
Across both indexes, 206 questions and two caps, all 824 first-ten sequences matched the live runs.

On 56 ordering comparisons with saved scores and a cap of five, median ranking time was 9.2 microseconds before the change, 23.8 with repeated excerpt checks and 15.0 with one check per excerpt.
This local measurement rotated the three versions across 100 batches of five passes each after 30 warmup passes.
It ran alongside the live replays.
It measures only the ranking function and excludes model inference and database access.

## Reproduce

Use the [pinned input and loopback database](../README.md#how-to-run-it) and [local reranking setup](../passages/deep-messages.md#method-and-limitations).
The first command checks stored results offline.
Run the remaining commands at commit `1c097cc` to compare all four configurations against the reconstructed rankings.
Use [the age and spending comparison](quantities.md#reproduce) to verify the current order.

```sh
node experiments/memory-bench/compare-durations.mjs
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank > "$dir/open5.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users > "$dir/all5.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank --deep > "$dir/open12.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --deep > "$dir/all12.jsonl"
node experiments/memory-bench/compare-durations.mjs "$dir/open5.jsonl" "$dir/all5.jsonl" "$dir/open12.jsonl" "$dir/all12.jsonl"
```

The [stored changes](../../results/personal-history/durations.jsonl) record the zero-based positions selected for slots four and five for each changed question, index and cap.
The baselines are the [count reader](count-messages.md) at five and the [money and timeline reader](history-details.md) at twelve.
