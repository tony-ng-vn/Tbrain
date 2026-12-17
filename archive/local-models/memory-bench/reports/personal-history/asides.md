# Events mentioned in passing

On cleaned LongMemEval-S, Tbrain retrieved every required message among the first five for 388 of 470 questions (82.55%) with embeddings for every user message.
That is three more than [v0.99.0](preferences.md), leaving 39 to reach the [427 target](discussions.md).
The index with only the opening user message embedded stayed at 386 (82.13%).
We did not rerun the competing system.

## Paired results

Each pair gives the previous and updated results on the same 470 questions.
The two caps of five and twelve messages per conversation produced identical changes at five.
The all-sessions column counts a question when every required conversation appears, even if the specific supporting message is missing.

| Index | Changed lists | Complete at five | Any at five | All sessions | Message nDCG at five |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 17 | 386 / 386 | 444 / 444 | 425 / 426 | 0.81798 / 0.81832 |
| Expanded | 22 | 385 / 388 | 448 / 449 | 427 / 431 | 0.79864 / 0.80031 |

The opening index added 17 citations to the first five, one of them a labeled supporting message.
The expanded index added 23, five of them supporting messages.
Neither index lost a supporting message from the first five.
Most additions had no supporting label.
No question lost complete coverage at any cutoff from four through nine.
The first three, the set of ten and the order after ten stayed fixed.

All three complete gains were on development, from 200 to 203 of 237 questions on the expanded index.
Reserved stayed at 185 of 233.
The opening index stayed at 194 on development and 192 on reserved.
The paired 95% interval for the expanded gain is zero to seven questions.
The reserved gain in conversation coverage on both indexes did not recover every required message.

## What would it take to reach 427?

These categories partition the questions using the returned lists and supporting labels.
They assume perfect choices and ignore the cost of identifying the right evidence.
The reader never sees the labels.

| With twelve citations allowed per conversation | Opening | Expanded |
| --- | ---: | ---: |
| Already complete at five | 386 | 388 |
| Could complete from forty while keeping the first three | 34 | 30 |
| Could complete from forty while keeping the first, but not the first three | 4 | 9 |
| Would also have to replace the first result to complete from forty | 3 | 4 |
| Need a message from positions 41 through 50 | 10 | 28 |
| Missing a message from the first fifty | 27 | 5 |
| Need more than five messages at any depth | 6 | 6 |

Even a perfect choice from forty with the first three fixed tops out at 420 on the opening index and 418 on the expanded index.
Keeping just the first result raises those ceilings to 424 and 427.
Reaching 427 that way requires recovering every feasible expanded question without losing any complete hit.
Looking beyond forty offers 28 more opportunities at a cap of twelve compared with seven at a cap of five on the expanded index.

## When a new conversation can enter

For personal counts with "how many" or "total", the local hybrid reader can use a second conversation in place of a repeated citation.
This happens after the [opening preference for counts](count-messages.md) and requires reranking with multiple citations per conversation.
The first three results stay fixed.
The reader keeps the earliest result for each conversation in the first five.
A repeat at position four or five stays if its first 700 characters include a digit or a recognized action report such as "we recently bought" or "I have paid".

The reader looks at positions six through ten in order.
An opening message can enter if it comes from a new conversation, has a user role under the same rules as the citation and contains two clues in its first 700 characters.
One is a change of topic such as "by the way" or "speaking of".
The other is a digit, time clue or first-person action report.
For example, a request for walking routes could include "By the way, we bought new hiking boots last week".
That detail may help count purchases across conversations.

Each new conversation can supply only one opening.
The reader fills any unused slot from the earlier results and retains the relative order within both groups.
The set of ten and all later results stay fixed.
No extra model call, database read or embedding is needed.
The English wording can miss spelled-out quantities, treat plans as reports or promote an unrelated aside.
A displaced follow-up can contain a correction.

## What we tried

We first fit a regularized logistic regression to predict which messages supported personal event answers on the development split.
The features included rank, conversation frequency, speaker, time and action wording, question terms and passage length.
Five folds grouped both indexing budgets for each question together.
Selecting the last two slots by predicted score from positions four through forty gained one complete hit and lost eight with opening embeddings.
It gained one and lost six with all user messages embedded.
These are exploratory out-of-fold counts on development, with no evaluation on reserved questions for this model.
We discarded the model.

We then compared simpler rules for repeated citations, including number, opening and past-action preferences.
An opening preference without the topic change clue displaced a needed follow-up on a reserved question.
Both splits influenced rule selection.
The intervals use 10,000 paired bootstrap samples and omit that selection effect.
These results cannot establish gains on unseen histories, answer generation or large approximate indexes.

## Cost and verification

Four live replays used exact vector scans in isolated histories with cached Nomic q8 document embeddings and local MiniLM scores.
They excluded thirty abstention questions.
The reader checked conversation identity, role and text for 22,879 and 23,373 citations at a cap of five and 23,036 and 23,447 at a cap of twelve.

We separately timed just the ranking function with saved scores, a cap of five and the 173 personal count questions under both indexing budgets.
Across both caps, all 692 first-ten sequences from the updated function matched the live replays.
After thirty warmup passes per version, we alternated order for 100 pairs of batches, each covering five passes over the 346 inputs.
The median batch time per ranking rose from 14.57 to 15.69 microseconds after the live runs finished.
During concurrent replays it rose from 17.59 to 18.29 microseconds.
These timings exclude inference and database work.

## Reproduce

Use the [pinned input and loopback database](../README.md#how-to-run-it) and [local reranking setup](../passages/deep-messages.md#method-and-limitations).
The first command reconstructs rankings from the [previous results](preferences.md) and the [two zero-based positions](../../results/personal-history/asides.jsonl) selected for each changed list.
Use commit `b9624c9` for the live commands below and [the age and spending comparison](quantities.md#reproduce) for the current reader.
The last command checks every field of all four replays against those rankings, including unchanged questions.
The comparator checks that each new citation starts a previously absent conversation and that the first citation for each original conversation remains.

```sh
node experiments/memory-bench/compare-asides.mjs
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank > "$dir/open5.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users > "$dir/all5.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank --deep > "$dir/open12.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --deep > "$dir/all12.jsonl"
node experiments/memory-bench/compare-asides.mjs "$dir/open5.jsonl" "$dir/all5.jsonl" "$dir/open12.jsonl" "$dir/all12.jsonl"
```
