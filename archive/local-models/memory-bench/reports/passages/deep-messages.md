# More citations from a matching conversation

With all user messages indexed, increasing the per-conversation cap from five to twelve raised complete message coverage at fifty from 444 to 456 of 470 questions (97.02%).
This reduced misses from 26 to 14.
The [published comparison](neighbors.md) reports 99.15% for Attemory.
Halving that reported error requires 469 complete hits, leaving a gap of 13.
We did not rerun Attemory.

## Paired results

Both readers had a budget of fifty returned messages across all conversations.
The control is the [v0.93.0 ranking](../personal-history/count-messages.md).
Each pair shows the five-message and twelve-message caps in that order.

| Index | Complete at 50 | Gains / losses | At least one at 50 | Development (237) | Reserved (233) | Paired 95% interval |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Opening | 435 / 441 | 6 / 0 | 456 / 461 | 217 / 220 | 218 / 221 | 2 to 11 |
| Expanded | 444 / 456 | 15 / 3 | 459 / 465 | 223 / 226 | 221 / 230 | 4 to 20 |

Intervals are net changes in complete hits over 10,000 paired resamples.
The expanded index lost one multi-session hit and two temporal hits, all in development.
It gained four multi-session hits, two temporal hits, three preferences and six other single-session hits.
The opening index gained three assistant replies, one user fact, one preference and one knowledge update.

No question gained or lost complete coverage at five, ten, twenty or forty.
Complete hits at five remained 381 with opening vectors and 378 with expanded vectors.
On shorter lists, reranking changed the order of existing results within the first forty on five opening and one expanded question.
The replays read back 23,036 and 23,433 message citations respectively.

## Why limit the first forty candidates

The earlier reader could find the conversation but omit a sixth matching message even if the caller requested several pages.
Local episode and hybrid searches can now take up to twelve eligible passages per conversation.
The default remains one.
The page limit remains twenty, and the hosted cap remains five.

Extra passages compete by the same keyword and vector costs as before.
Letting them compete immediately can shift a large share of the passages seen by the local reranker.
Instead we give the first forty candidates under the five-message cap priority.
This covers the full current reranking window when there are at least forty candidates.
Shorter lists can grow within that window, which can reorder earlier hits after reranking.
After forty, new evidence from one conversation competes directly with matches from other conversations.
The cap changes neither the filters nor the amount of text per citation.

## Method and limitations

We first explored adding weaker vector neighbors and nearby turns.
The added results often crowded out relevant evidence for little gain.
We then compared caps of six, eight, ten and twelve and different placements of additional eligible matches.
The exploratory SQL collector used every history, including the reserved split, because a temporary split filter did not apply.
We recalculated results by stored question ID and checked both splits before the final live replays.
All scores here come from the final reader.
These are reused histories and the paired bootstrap intervals omit the effects of rule selection.

Both runs used the same 470 non-abstention questions from cleaned LongMemEval-S, local hybrid search, exact vector selection within each history, cached Nomic q8 document embeddings and MiniLM reranking.
Opening indexes the first user turn in each conversation.
Expanded indexes all user turns.
A complete result includes every labeled user and assistant message.
The experiment measures retrieval and leaves answer accuracy, latency and approximate vector performance open.

## Reproduce

Use commit `b5f10e9` for the live reader commands below.
Use [the age and spending comparison](../personal-history/quantities.md#reproduce) to verify the current order.

Use the [pinned input and loopback database](../README.md#how-to-run-it).
Run the first command for the offline comparison.
The remaining commands replay both indexes and compare all fields against the stored results.

```sh
node experiments/memory-bench/compare-deep-messages.mjs
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank --deep > "$dir/deep-opening.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --deep > "$dir/deep-expanded.jsonl"
node experiments/memory-bench/compare-deep-messages.mjs "$dir/deep-opening.jsonl" "$dir/deep-expanded.jsonl"
```

Each [record](../../results/passages/deep-messages.jsonl) saves the length of the unchanged prefix and a replacement suffix relative to the [previous reader](../personal-history/count-messages.md).
The comparator checks uniqueness, the cap and retention of the original first forty when available.
For shorter lists it checks that all original citations survive.
The reader verified page consistency and checked each returned message against its source identity, text and role.
