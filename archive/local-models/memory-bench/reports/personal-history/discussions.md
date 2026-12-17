# Finding a reply from a shared discussion

On cleaned LongMemEval-S, Tbrain returned every labeled message in the first five results for 377 of 470 questions (80.21%) with the opening user turns indexed.
[Attemory large](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md) reports 81.70% at five and 99.15% at fifty.
Halving the errors implied by those rounded percentages takes 427 and 469 complete hits respectively.
The opening index is 50 questions short at five and 34 short at fifty.
The expanded index is 56 short at five and 25 short at fifty.
These are published targets from a different model and indexing pipeline.
We have not reproduced the external run.

## Which message comes first

When a question says "we discussed" or "our previous chat", either speaker might have supplied the detail.
The reader used to treat both phrases as evidence of a personal event.
That made the user's question outrank a more relevant reply in some conversations.

For recognized discussion questions, episode and hybrid search now cancel the threefold user weight when choosing among keyword citations.
The original conversation score still uses that weight.
The change also applies to reminders of names, titles, numbers and addresses.
Explicit advice cues take precedence, and recognized personal actions and joint decisions retain the user preference.
These are English heuristics and can misread intent.
A role filter still limits eligibility.
The reader returns each message with its recorded role and source.

This changes which citation can come first and which additional messages fit in the per-conversation budget.
The optional local reranker still preserves its input's first hit.
It skips the personal, event and deeper user preferences for shared discussions.
No new model or indexing pass is required.

## Paired results

Both runs used local hybrid search with reranking, a five-message cap per conversation and the same [two indexing budgets as v0.80.0](events.md).
A complete hit requires every labeled message.
An any hit requires at least one.

| User turns indexed | Cutoff | Complete before / after | Gains / losses | Any before / after |
| --- | ---: | ---: | ---: | ---: |
| Opening | 1 | 94 / 103 | 10 / 1 | 310 / 319 |
| Opening | 5 | 375 / 377 | 2 / 0 | 441 / 443 |
| Opening | 10 | 408 / 410 | 2 / 0 | 447 / 449 |
| Opening | 20 | 426 / 428 | 2 / 0 | 451 / 453 |
| Opening | 50 | 434 / 435 | 1 / 0 | 455 / 456 |
| All | 1 | 94 / 103 | 10 / 1 | 310 / 319 |
| All | 5 | 367 / 371 | 4 / 0 | 439 / 443 |
| All | 10 | 406 / 408 | 2 / 0 | 449 / 451 |
| All | 20 | 423 / 425 | 2 / 0 | 451 / 453 |
| All | 50 | 443 / 444 | 1 / 0 | 458 / 459 |

The rule changed 12 questions in each run.
One supporting user message fell from first to second in both runs.
An earlier trial also pushed evidence of a joint decision from eighth to outside the first 50 with the opening index.
That prompted the decision exception.

All top-five gains were on single-session assistant questions, reaching 50 of 56 on both indexes.
The 237 development questions stayed at 188 and 189 complete hits respectively.
The 233 reserved questions rose from 187 to 189 and from 178 to 182.
We inspected errors on both splits while designing the rule.
The results are exploratory and may overstate performance on new data.
The paired 95% bootstrap intervals for the net top-five change are 0 to 5 and 1 to 8 questions, using 10,000 resamples.
They do not account for rule selection.

## What still fails at five

The categories below are mutually exclusive and evaluated in order after complete hits.

| Reason | Opening | All |
| --- | ---: | ---: |
| More than five messages required | 6 | 6 |
| All required messages present by rank 50 | 53 | 67 |
| Every required conversation present by 50 but some supporting messages missing | 29 | 24 |
| At least one required conversation absent at 50 | 5 | 2 |

Reordering the current 50 candidates could reach at most 430 complete hits with the opening index and 438 with all user turns.
That assumes perfect ordering within the available candidates.
The current model scores only the first 20.

## Reproduce

Use commit `7784864` for the reader commands below.
See [count messages](count-messages.md#reproduce) for the current replay.

The first command scores the saved changes against the v0.80.0 rankings.
For a full replay use the [pinned input and isolated database setup](../README.md#how-to-run-it).
The model weights may download on first use.

```sh
node experiments/memory-bench/compare-discussions.mjs
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank > "$dir/opening.jsonl"
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users > "$dir/expanded.jsonl"
node experiments/memory-bench/compare-discussions.mjs "$dir/opening.jsonl" "$dir/expanded.jsonl"
```

The measured runs reused cached Nomic q8 document vectors from the previous comparison.
The expanded run processed the two splits separately with the same vectors.
The reader checked the first five against a larger page and verified the text, role and identity of 22,879 opening and 23,373 expanded message citations.
The comparator checks every replayed row against the original data plus the 12 saved changes, including the expanded run's conversation rankings.
This exercise uses exact vector search and excludes the 30 abstention questions.
It measures retrieval only and gives no evidence of latency, answer quality or production performance.
