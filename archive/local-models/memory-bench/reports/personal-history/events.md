# Counts, timelines and indexing later messages

On cleaned LongMemEval-S the revised local reranker recovered every labeled message in five results for 375 of 470 questions with the opening user message indexed.
That is 79.79%, up from 77.66%.
[Attemory large](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md) reports 81.70%.
Halving the reported error requires 427 complete hits, leaving a gap of 52 questions.
The systems use different models and indexing budgets and we have not reproduced the external run.

## Separate the two changes

We measured the same 470 histories with the previous and revised rerankers and two vector budgets.
The expanded index is a benchmark option only.
No production indexing policy changed.

| Index and ranking | All at 5 | Any at 5 | All at 10 | All at 20 | All at 50 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening user turns, previous | 365 | 439 | 402 | 426 | 434 |
| Opening user turns, revised | 375 | 441 | 408 | 426 | 434 |
| All user turns, previous | 361 | 440 | 403 | 423 | 443 |
| All user turns, revised | 367 | 439 | 406 | 423 | 443 |

With one result per conversation and no reranker, indexing all user turns changed complete session recall at five from 436 to 437 and any-session hits from 460 to 464.
In that mode six questions gained complete coverage and five lost it.
With up to five messages per conversation, indexing more user turns helped deeper retrieval but pushed some supporting quotes out of the first five.
The additional vectors compete with keyword matches within the same result budget.

| Change at five | Gains | Losses | Dev before / after | Reserved before / after | Paired 95% interval for net hits |
| --- | ---: | ---: | ---: | ---: | ---: |
| Expand index, sessions | 6 | 5 | 217 / 219 | 219 / 218 | -5 to 8 |
| Expand index, previous message ranker | 4 | 8 | 183 / 183 | 182 / 178 | -11 to 3 |
| Revise ranker, opening turns | 13 | 3 | 183 / 188 | 182 / 187 | 2 to 18 |
| Revise ranker, all user turns | 9 | 3 | 183 / 189 | 178 / 178 | 0 to 13 |

The intervals use 10,000 paired bootstrap samples of the 470 question outcomes.
They describe variation within this benchmark and do not account for model selection or overlap among histories.
The expanded index showed no net gain on the reserved split and lost one any-message hit overall with the new ranking.
Two of its three complete-hit losses were requests to recall earlier discussions.
Both looked personal to the intent classifier even though they needed an assistant reply.
With opening turns, temporal questions rose from 95 to 100 complete hits and multi-session questions rose from 76 to 82, while single-session user questions fell from 60 to 59.

The rule applied to 272 questions.
Every other ranking was checked for equality.
The reader verified 22,879 message citations for the revised opening run and 23,373 in each expanded run.
Each expanded run also checked 9,143 keyword and 9,378 hybrid conversation citations.
Labels, history sizes and keyword rankings were fixed.
On each index the revision preserved the first result, the same set of messages through position 40 and the ordered tail.

## How the ranking changed

The opt-in local reranker looks for English count and timeline cues, including "how many", "total", "first" and "when".
It skips this step for recognized questions about previous assistant replies.
For the first 20 candidates, it adds 12 times the positive part of cosine similarity minus 0.45 to the [existing model and rank score](../conversation-ranking/rerank.md).
A user passage with a past-activity cue in its first 700 characters gets another 0.75 points.
A missing or invalid vector earns no similarity bonus.
This can favor indexed evidence over an equally useful unindexed passage.
An ambiguous word such as "order" can also trigger the preference in a question about a purchase.

The first result stays fixed.
The existing [deeper preference](../passages/deeper.md) still applies to positions 11 through 40 for personal questions.
The reader asks for no extra model calls and only calculates the additional distances for a cold ranking of a matching query.
The cache contains ordered IDs and the existing validity stamp.
It does not retain passage vectors or expose distances in the response.

We explored several combinations of rank, speaker, time, episode diversity and vector weights on 237 development questions.
The chosen rule improved coverage at five and ten with both index sizes before we evaluated it on the other 233.
Earlier work has already used both splits.
This is public regression evidence, with selection bias and no fresh production sample.

## Cost and scope

Each history ran in an isolated PostgreSQL database with one passage per nonblank turn and keyword search across both speakers.
We reused Nomic q8 embeddings of the first 256 characters of the opening user turns, then embedded remaining user turns in development and reserved order.
Keeping the original batches matters because quantization can depend on padding and other inputs.
The expanded fixture has 114,894 indexed passages instead of 22,354, a 5.14x increase.
It has 89,461 distinct user prefixes after deduplication.
The 768-dimensional float32 payload alone grows from about 65.5 MiB to 336.6 MiB before database and index overhead.
The fixture excludes assistant embeddings, longer vector inputs, approximate traversal and the 30 abstention questions.
It does not measure generated answers or prescribe reindexing a private archive.

In a separate timing run, 140 development questions triggered the new rule.
Each used one warmup pair and four alternating pairs against the expanded index on a local Apple M4 Pro.
Both readers returned the expected first five for all 560 measured pairs.
With the same precomputed query embeddings and MiniLM scores, median / p95 / p99 changed from 36.72 / 51.17 / 61.46 to 36.54 / 51.43 / 61.89 ms.
The measurement includes database ranking, attribution and local reordering with the ranking cache disabled.
Concurrent embedding and evaluation jobs shared the machine.
It excludes inference, external transport and follow-up reads.
There is no clear speed gain.

## Reproduce

The first command compares the saved rankings offline.
To reproduce the saved v0.80.0 rankings, run the remaining commands at commit `d42135f` with the [pinned input and isolated database setup](../README.md#how-to-run-it).
For the next change to citation selection see [shared discussions](discussions.md).
The model weights may download on first use.
The expanded run reuses the original embedding batches and adds later user turns.
Both commands check each citation against the reader, including the five-result prefix against the larger page.

```sh
node experiments/memory-bench/compare-indexing.mjs
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank > "$dir/events.jsonl"
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users > "$dir/users.jsonl"
node experiments/memory-bench/compare-indexing.mjs "$dir/events.jsonl" "$dir/users.jsonl"
```
