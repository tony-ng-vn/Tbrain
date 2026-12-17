# How many messages should one conversation get?

With five result slots on cleaned LongMemEval-S, allowing three citations per episode retrieved all supporting messages on 326 of 470 questions.
The [one-per-episode default](turns.md) retrieved them on 258.
A complete hit requires every user or assistant turn marked as supporting the answer.
Questions needing more than five messages stay in the denominator.

| Questions | Count | Default | Cap of three | Gains | Losses |
| --- | ---: | ---: | ---: | ---: | ---: |
| All | 470 | 258 | 326 | 77 | 9 |
| Development | 237 | 131 | 167 | 42 | 6 |
| Reserved | 233 | 127 | 159 | 35 | 3 |
| Single session, user | 64 | 47 | 57 | 10 | 0 |
| Single session, assistant | 56 | 26 | 46 | 20 | 0 |
| Preferences | 30 | 11 | 13 | 2 | 0 |
| Multi-session | 121 | 53 | 64 | 16 | 5 |
| Temporal | 127 | 79 | 87 | 12 | 4 |
| Knowledge updates | 72 | 42 | 59 | 17 | 0 |

At least one supporting message appeared on 420 questions, up from 384.
The first five messages covered an average of 3.64 distinct sessions.
Complete session coverage within those slots fell from 436 questions to 405.
On multi-session questions alone it fell from 109 to 90 of 121.
Reading farther until five distinct sessions appear recovers 436, at the cost of inspecting more messages.
Keep the default for breadth.

At up to 50 messages, complete turn coverage reached 393 of 470.
The earlier one-per-episode run stopped at 20, so there is no paired comparison at 50.
[Attemory reports](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md) 81.70% at five and 99.15% at fifty with Qwen3.5 9B.
Halving the published error rates would require 427 and 469 complete hits, respectively.
These are diagnostic targets based on rounded published scores.
We have not reproduced the competitor run locally.

## Method

The first citation in each episode keeps its original rank.
The second and third start at 1.5 and 2 times the episode rank and are pushed farther down in proportion to the ratio of the strongest score to their score.
Only eligible keyword matches can supply extra passages.
We explored caps of two, three and five and different rank penalties on development histories.
The reserved questions were used in earlier experiments and are not a fresh test set.

The [hybrid fixture](../conversation-ranking/hybrid.md) used exact vector scans and reused local q8 vectors for the first 256 characters of the opening user message in each session.
All messages were searchable by keyword.
The harness checked a separate five-hit request against the longer result for every question.
It checked the identity, role and excerpt for 22,348 citations against the public histories and read each back through the evidence API.
Only question IDs, supporting positions and result positions are stored.
The scorer checks that the first citation for each session matches the original ordering over the shared range.
The results do not establish answer accuracy, latency, approximate index performance or abstention quality.

## Reproduce

Run the first command offline for the recorded comparison.
To reproduce these historical results, run the database commands at v0.74.0 with the [pinned data and disposable database setup](../README.md#how-to-run-it).
See [paraphrase coverage](neighbors.md) for the later hybrid reader.

```sh
node experiments/memory-bench/compare-multiple.mjs
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --multiple > "$dir/multiple.jsonl"
node experiments/memory-bench/compare-multiple.mjs "$dir/multiple.jsonl"
```
