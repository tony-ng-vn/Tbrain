# Opening user reports in count questions

On cleaned LongMemEval-S, Tbrain retrieved every supporting message within five results on 381 of 470 questions (81.06%) when indexing the first user message and 378 (80.43%) when indexing all user messages.
The [published comparison](discussions.md) reports 81.70% for Attemory large.
The target of 427 requires 46 more complete hits with the opening index or 49 with the expanded index.
We did not rerun the other system.

## Paired results

Both readers used local hybrid search with reranking and up to five messages per conversation.
Each pair compares v0.92.0 with v0.93.0.
A complete hit needs every labeled user and assistant message in the first five results.

| Index | Changed rankings | Complete | Gains / losses | At least one | Message nDCG | All sessions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Opening | 64 | 377 / 381 | 6 / 2 | 443 / 443 | 0.81227 / 0.81508 | 418 / 423 |
| Expanded | 61 | 371 / 378 | 9 / 2 | 443 / 445 | 0.78906 / 0.79394 | 421 / 425 |

| Index | Development (237) | Reserved (233) | Paired 95% interval for overall change |
| --- | ---: | ---: | ---: |
| Opening | 188 / 189 | 189 / 192 | -1 to 10 questions |
| Expanded | 189 / 193 | 182 / 185 | 1 to 14 questions |

The intervals use 10,000 paired bootstrap samples.
The opening interval includes zero.
Both indexes lost one complete hit on development and one on reserved.
The opening index lost a multi-session question and a knowledge update.
The expanded index lost a multi-session question and a temporal question.
In these cases the reader retained the conversation but pushed a supporting follow-up below fifth.
All previously complete session hits at five survived.
The first three messages remained identical, and coverage at ten, twenty and fifty stayed fixed.
The two replays verified 22,879 and 23,373 message citations respectively.

## Scope

Local hybrid search with reranking can return multiple messages per conversation.
For questions with "how many" or "total", a later follow-up may repeat the topic and use past tense without giving the fact needed for the count.
The opening message can contain the original report.

The reader keeps the first three citations.
If a user opening is present at positions four through ten, it reconsiders those seven positions without the 0.75 past-event bonus and adds 1.5 to each user opening.
It takes the best two only if the first five still represent every conversation they did before.
The two selected citations retain their prior relative order, as do the remaining five.
The ten candidates, the later results and every source and visibility check stay fixed.
The only additional input is whether a candidate starts at offset zero.
There are no new model passes or database queries.

The preference can displace a relevant follow-up, including a correction.
It uses English cues, skips recognized advice and discussion requests and does not affect single-citation ranking.
An opening is eligible only if the original search already selected it.

## Selection and limitations

We inspected development errors and tried spreading citations across more conversations, favoring factual or time cues and preferring opening messages.
A simple preference for previously unseen conversations lost seven complete message hits on development with the opening index and nine with the expanded index.
We rejected that approach.
We tried combinations of cue weights and scopes on saved development scores.
We checked the opening preference, how many early results to protect and alternative conversation safeguards on reused reserved questions.
The final rule protects three early hits and refuses to lose a conversation, even when a different conversation would replace it.

The comparison uses all 470 cleaned non-abstention LongMemEval-S questions, exact local vector selection in isolated histories, cached Nomic q8 document vectors and local MiniLM.
The reserved split is a regression check on familiar histories.
The intervals omit the effect of tuning.
This measures evidence retrieval, leaving answer accuracy, abstentions and production latency open.

## Reproduce

Use commit `40aa8fb` for the live commands below.
Use [the age and spending comparison](quantities.md#reproduce) to verify the current order.

Use the [pinned input and loopback database](../README.md#how-to-run-it).
The first command reads the stored rankings offline.
The next three run both indexing budgets and check the full results against the stored comparison.

```sh
node experiments/memory-bench/compare-count-messages.mjs
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank > "$dir/opening.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users > "$dir/expanded.jsonl"
node experiments/memory-bench/compare-count-messages.mjs "$dir/opening.jsonl" "$dir/expanded.jsonl"
```

The [records](../../results/personal-history/count-messages.jsonl) store only changed fourth and fifth citations as zero-based positions in the previous [discussion rankings](discussions.md).
The comparator reconstructs each full list, rejects a lost conversation and checks the live replay including every unchanged question.
The reader compared short and long pages and verified each returned message against the source conversation, role and text.
