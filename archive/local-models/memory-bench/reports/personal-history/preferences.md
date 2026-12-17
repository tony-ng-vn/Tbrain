# Personal recommendations

On cleaned LongMemEval-S, the opening index found every supporting message in the first five results for 386 of 470 questions (82.13%).
The expanded index did so for 385 questions (81.91%).
These are 41 and 42 questions short of the [427 target](discussions.md), which halves the errors implied by the published 81.70% figure.
We have not rerun the other system under matching conditions.

## What moves

For a personal question with "can you recommend", "could you suggest" or the equivalent with "would", the local hybrid reader can favor a user message about a preference or background.
This requires reranking and a cap of more than one citation per conversation.
The reader uses the role returned with the citation.
A speaker label on its own cannot qualify an unattributed message.

We keep the first three results.
After the usual personal ranking, the earliest two matching user messages from positions four through forty can fill slots four and five.
If only one qualifies, the earliest remaining result fills the other slot.
We retain the relative order of the chosen pair and of the remaining messages.
The reader considers the first 700 characters of each excerpt and looks for English phrases such as "I enjoy", "I prefer" and "I work in".
It can select a stale or irrelevant statement and displace a conversation from the first five.
It never saves a preference or decides that it still applies.

A short first page now reads up to forty eligible candidates instead of twenty for these questions.
Only the first twenty need passage scores.
Repeated and overlapping pages use the same ranking window.
No message from beyond forty can enter, and no message leaves the first forty.

## Paired results

We compared v0.98.0 and the updated reader with exact vector scans in isolated histories, cached Nomic q8 document embeddings and local MiniLM scores.
The opening index embeds the first user message in each conversation and the expanded index embeds every user message.
Caps of five and twelve messages per conversation gave the same results at five.
The table counts questions with every supporting message, at least one supporting message and every supporting conversation among five results.
Each pair shows the previous and updated scores.

| Index | Complete | At least one | All conversations | Message nDCG | Original ranks entering the first five |
| --- | ---: | ---: | ---: | ---: | --- |
| Opening | 384 / 386 | 443 / 444 | 424 / 425 | 0.81653 / 0.81798 | 7, 21 |
| Expanded | 382 / 385 | 445 / 448 | 426 / 427 | 0.79567 / 0.79864 | 6, 7, 8, 11, 14 |

The expanded index reached 427 for conversations, but the target here requires every supporting message.
Two lists changed on the opening index and three on the expanded index.
Every changed list gained complete message coverage at five.
Neither index lost complete conversation coverage at five or complete message coverage at any cutoff from four through thirty-nine.
Both gained one complete hit at ten.
At twenty only the opening index gained one, from position twenty-one.
At fifty, the cap of twelve still yielded 442 and 465 complete hits respectively.

| Index | Preference questions (30) | Development (237) | Reserved (233) | Paired 95% interval for overall change |
| --- | ---: | ---: | ---: | ---: |
| Opening | 17 / 19 | 192 / 194 | 192 / 192 | 0 to 5 questions |
| Expanded | 17 / 20 | 197 / 200 | 185 / 185 | 0 to 7 questions |

All gains came from development questions asking about preferences.
We tested broader wording and candidate windows on these histories.
A broader rule including habits and favorites lost a complete hit on a reserved hotel question under both indexing budgets.
Both splits informed the choice of wording.
The paired intervals use 10,000 resamples and omit the effects of this selection.
There is no independent evidence of a gain on new questions.

The four live runs checked conversation identity, role and text for 22,879 and 23,373 citations at a cap of five and 23,036 and 23,447 at a cap of twelve.
The benchmark excludes thirty abstentions and does not measure answer quality.

## Cost of reading more candidates

On ten million synthetic passages we compared v0.98.0 with the new reader using the [same two sets of terms](personal-tail.md#timing-check) prefixed by "Can you recommend for me ".
We requested the first five results with a cap of twelve.
We used a fixed vector and zero passage scores in a local read-only PostgreSQL transaction with no application ranking cache.
After four warmup pairs, we alternated the execution order for 100 measured pairs per query.
Medians average the middle two observations and percentiles use nearest rank.
Each cell gives previous and updated times in milliseconds.

| Terms | Hits across all pages | Median | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| Mixed | 74 | 12.27 / 12.32 | 12.94 / 12.99 | 13.18 / 13.28 |
| Overlapping | 155 | 18.56 / 18.86 | 19.52 / 19.70 | 19.96 / 20.06 |

Both full lists retained the same IDs in the same order.
These queries measure the extra read and ranking work without inference.
They cannot establish end-to-end latency or the usefulness of promoted messages.

## Reproduce

Use the [pinned input and loopback database](../README.md#how-to-run-it) and [local reranking setup](../passages/deep-messages.md#method-and-limitations).
The first command reconstructs the rankings offline from the [previous reader](durations.md) and [zero-based positions](../../results/personal-history/preferences.jsonl) for each changed pair.
Use commit `235bfc4` for these live runs and [the count comparison](asides.md#reproduce) for the current reader.
The final command compares all four live runs with the reconstructed records, including unchanged questions and every citation in order.

```sh
node experiments/memory-bench/compare-preferences.mjs
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank > "$dir/open5.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users > "$dir/all5.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank --deep > "$dir/open12.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --deep > "$dir/all12.jsonl"
node experiments/memory-bench/compare-preferences.mjs "$dir/open5.jsonl" "$dir/all5.jsonl" "$dir/open12.jsonl" "$dir/all12.jsonl"
```
