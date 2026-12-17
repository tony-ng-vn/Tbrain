# Same-day action reports in personal timeline searches

On 470 cleaned LongMemEval-S questions with all user turns indexed, wide hybrid reranking retrieved every required conversation in the first five for 452 questions, up from 451.
The gain came from development.
There were no losses in complete top-five coverage across the four comparisons.

## Paired results

Each pair shows v0.91.2 and v0.92.0 on the same questions, excluding 30 abstentions.
Opening indexes the first user message per conversation.
Expanded indexes every user message.
All four paths use local reranking.
The Changed column counts questions where the order differed.
The All columns require every labeled conversation and Any requires at least one.

| Mode and index | Changed | All at 5 | Any at 5 | All at 10 | nDCG at 5 | nDCG at 10 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Wide opening | 14 | 449 / 450 | 464 / 466 | 462 / 462 | 0.95475 / 0.95661 | 0.96041 / 0.96087 |
| Wide expanded | 14 | 451 / 452 | 464 / 465 | 467 / 467 | 0.95819 / 0.95925 | 0.96457 / 0.96483 |
| Blend opening | 16 | 448 / 448 | 464 / 465 | 462 / 462 | 0.95691 / 0.95786 | 0.96297 / 0.96322 |
| Blend expanded | 13 | 450 / 451 | 465 / 466 | 467 / 467 | 0.96395 / 0.96487 | 0.97036 / 0.97045 |

All additional complete and partial hits at five came from the 237 development questions.
On the 233 reserved questions, top-five nDCG rose from 0.96537 to 0.96565 on wide opening, 0.96260 to 0.96288 on wide expanded and 0.96549 to 0.96577 on blend opening.
It stayed at 0.96866 on blend expanded.
Complete supporting-message coverage at five stayed at 269 on both opening runs and 267 on both expanded runs.
The four replays checked 216,755 returned passages including repeated reads across configurations.

## What can still improve

The [ledger targets](../README.md#the-first-measurable-gap) are 462 complete results at five, 467 at ten and session nDCG of 0.98470 at ten.
The expanded indexes have room for 464 complete top-five results if the reader always chose the best four companions for the first result.
Three questions require six conversations and three more have a required conversation outside the first ten.
The opening indexes have a ceiling of 459 under the same constraints.
At least one question on each path has no relevant session in the first ten.
Changing their order alone cannot reach the any-hit targets of 470 at five and ten.
These ceilings use labels for diagnosis only.

## Change and limitations

Personal questions containing "ago" can match unrelated references to a time interval.
The [previous reader](actions.md) already promoted recent first-person actions below rank five.
After that step, the reader looks for an eligible user opening with both a recent action and a same-day phrase.
For example, "We just finished the hike this morning" has both clues.
An opening with "I just need advice today" has only one.
It gives these reports priority when choosing the four results after the fixed first hit from the previous top ten.
It preserves order within each resulting group of five, including when more than four qualify.
The rule adds no queries or model calls.

This English cue can mistake a plan or quotation for a report, or combine two unrelated sentences.
It does not compare event dates and cannot establish that an event happened on a particular day.
The change only applies to local reranking with one citation per conversation and an eligible user opening.
A relevant session may still cite the wrong message.

We examined missed development questions and tried variants of action, time and rank signals on saved scores.
We also checked both a fixed score bonus and the priority rule on reserved histories.
We chose priority to avoid another numeric weight and because it ranked reserved sessions better in the saved wide results.
Both splits have been reused.
The results measure retrieval on familiar histories, without an independent replication, answer generation or a new run of any competitor.

## Reproduce

Use the [pinned cleaned LongMemEval-S input and loopback database](../README.md#how-to-run-it).
The first command scores stored results offline.
The remaining commands run both search modes and check all returned citations and positions against the saved results.

```sh
node experiments/memory-bench/compare-timeline.mjs
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/episodes.mjs "$dir/s.json" --wide > "$dir/wide-opening.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --wide --all-users > "$dir/wide-expanded.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --blend > "$dir/blend-opening.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --blend --all-users > "$dir/blend-expanded.jsonl"
node experiments/memory-bench/compare-timeline.mjs "$dir/wide-opening.jsonl" "$dir/wide-expanded.jsonl" "$dir/blend-opening.jsonl" "$dir/blend-expanded.jsonl"
```

The four runs used exact vector selection in isolated PostgreSQL histories, cached q8 document embeddings and local MiniLM.
Each short page matched the start of the longer page.
The harness checked the evidence identity, source conversation, role and text and read back each passage.
The records store only changed top-five positions relative to the [wide](counts.md) and [blend](../conversation-ranking/adjacent.md) controls at `5d723f3`.
