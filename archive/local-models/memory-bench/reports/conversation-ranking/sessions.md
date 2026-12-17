# One citation per conversation

With all user turns indexed, local hybrid reranking now finds all supporting conversations in the first five results for 438 of 470 LongMemEval-S questions (93.19%).
This recovers five complete hits over v0.82.0 and adds one over hybrid search without reranking.
The change applies only when reranking is enabled with the default one citation per conversation or an explicit cap of one.
[Multiple citations](../personal-history/discussions.md) are still much better at returning all of the actual supporting messages.

## Where the target stands

[Attemory large](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md) reports 96.38% complete session recall at five.
Halving its reported error requires at least 462 complete hits on 470 questions.
Tbrain is 24 short on the expanded index.
This is a comparison with a published figure from another model and retrieval pipeline.
We have not run that system locally.

| Reason at five, counted in order | Opening | All user turns |
| --- | ---: | ---: |
| Complete | 436 | 438 |
| More than five conversations required | 3 | 3 |
| Complete by ten | 13 | 13 |
| Remaining required conversations in the original twenty candidates | 9 | 9 |
| Missing at least one required conversation from those candidates | 9 | 7 |

Even a perfect ordering of the twenty candidates could reach at most 458 and 460 respectively.
The expanded run would need to recover at least two missing conversations on different questions even if all 22 ordering misses were fixed.

Two of the seven missing conversations on the expanded index appear at message ranks 21 and 49 in the [five-citation run](../personal-history/discussions.md).
They are both development cases.
That gives a reason to test a wider candidate pool, although message ranks and conversation ranks use different selection rules.

## What changed

One selected passage can be a poor proxy for a conversation with several speakers or events.
The local reranker now reduces the preferred speaker bonus from 2 to 0.5, the similarity multiplier for event questions from 12 to 6 and the past event bonus from 0.75 to 0.5 when returning one citation per conversation.
The original rank and MiniLM score keep the same weights.
The first hit stays fixed and the same twenty candidates compete for the first ten places.
The separate personal ranking of positions 11 through 40 still runs on deeper requests.

The table compares plain hybrid search, the previous reranker and the new reranker on identical histories.
A complete hit needs every labeled conversation, while any needs at least one.
Gains and losses compare the two rerankers question by question.

| Index | Cutoff | Complete plain / previous / new | Gains / losses | Any plain / previous / new |
| --- | ---: | ---: | ---: | ---: |
| Opening | 5 | 436 / 427 / 436 | 9 / 0 | 460 / 461 / 463 |
| All users | 5 | 437 / 433 / 438 | 5 / 0 | 464 / 463 / 464 |
| Opening | 10 | 454 / 444 / 452 | 8 / 0 | 467 / 463 / 466 |
| All users | 10 | 455 / 449 / 454 | 6 / 1 | 469 / 465 / 468 |

At ten, plain hybrid search still leads on both indexes.
At five and ten, exact supporting message coverage did not change between the two rerankers on any question.
It stayed at 268 and 267 complete hits for the two indexes.
One citation cannot capture multiple required messages from a single conversation.

We compared 200 weight combinations on the 237 development questions.
The selected weights recovered five complete hits at five with the opening index and four with the expanded index on development.
On the 233 reserved questions, complete hits rose from 212 to 216 and from 215 to 216.
Plain hybrid search still led on that split with 219 and 218.
Earlier experiments used both splits, so these are exploratory results.
The paired 95% bootstrap intervals for the net gains at five are 4 to 15 and 1 to 10 questions over 10,000 resamples.
They do not account for model selection.

## Reproduce

Use the [pinned cleaned LongMemEval-S file and disposable database setup](../README.md#how-to-run-it).
The first command scores the stored rankings offline.
The remaining commands replay the reader and check its first ten citations against the saved results.

```sh
node experiments/memory-bench/compare-sessions.mjs
EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3 node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank-sessions > "$dir/opening-one.jsonl"
EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3 node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank-sessions --all-users > "$dir/expanded-one.jsonl"
node experiments/memory-bench/compare-sessions.mjs "$dir/opening-one.jsonl" "$dir/expanded-one.jsonl"
```

The measured runs reused the Nomic q8 document vectors from [the indexing comparison](../personal-history/events.md) and used exact vector search.
The reader checked the first five against a larger page and verified identity, text and role on 9,310 opening and 9,378 expanded citations.
Each [opening](../../results/conversation-ranking/opening-sessions.jsonl) or [expanded](../../results/conversation-ranking/expanded-sessions.jsonl) record stores the selected zero-based turn number in the original hybrid order and two lists of zero-based positions in that order.
The original conversation positions come from [hybrid](../../results/conversation-ranking/hybrid.jsonl) and [users](../../results/conversation-ranking/users.jsonl) respectively.
The 30 abstention questions are excluded.
This measures retrieval on isolated histories and says nothing about answer quality or behavior under production load.
