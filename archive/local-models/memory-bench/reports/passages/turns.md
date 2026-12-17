# Does the citation contain the supporting message?

On cleaned LongMemEval-S, changing which passage represents each result raised complete supporting-turn retrieval at five from 210 to 258 of 470 questions.
Fifty-four questions improved and six regressed.
The same episodes appeared in the same order through twenty for all 470 questions.
Complete session retrieval stayed at 436 of 470.

| Questions | Count | Before | After | Gains | Losses |
| --- | ---: | ---: | ---: | ---: | ---: |
| Development | 237 | 108 | 131 | 29 | 6 |
| Reserved | 233 | 102 | 127 | 25 | 0 |
| Single session, user | 64 | 46 | 47 | 3 | 2 |
| Single session, assistant | 56 | 8 | 26 | 19 | 1 |
| Preferences | 30 | 9 | 11 | 2 | 0 |
| Multi-session | 121 | 44 | 53 | 11 | 2 |
| Temporal | 127 | 69 | 79 | 11 | 1 |
| Knowledge updates | 72 | 34 | 42 | 8 | 0 |

A complete result must include every turn marked as supporting the answer among the first five cited messages.
Any supporting turn was found on 384 questions, up from 353.
The scorer considers both user and assistant turns, as in [Attemory's diagnostic](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md).
The official user-only turn evaluation has a different retrieval unit.
Attemory reports 81.70% at five with its 9B configuration.
Halving its error rate requires 427 of 470.
With the current five sessions and one citation per episode, even an ideal selector could cover only 412.
Some questions require several messages from one session.
The [multiple citation experiment](multiple.md) lets those messages compete for the same five slots.

## What the runs establish

The [hybrid fixture](../conversation-ranking/hybrid.md) uses the exact scan, local q8 model and the first 256 characters of just the opening user turn per session for vectors.
All passages remain available to keyword search.
We used the same precomputed vectors for both database runs.
The harness reads back each citation and verifies the source excerpt and role.
It reads the answer markers only after ranking.
The stored pairs are zero-based session and message positions.
The development split informed the selection heuristics.
The reserved split was used for previous experiments, so it is not fresh external validation.
This test measures labeled evidence retrieval, leaving answer accuracy, abstention and hosted performance open.

The assistant preference reverses the usual user advantage for explicit requests about a past reply.
First-person questions give a smaller boost to user messages with concrete time or number cues.
These English heuristics can be wrong, for example when a number occurs in an unrelated question.
They do not change attribution, apply outside the eligible keyword matches or override source, role or date restrictions.

## Reproduce

Run the first command offline to compare the stored v0.72.0 and v0.73.0 results.
For a new run, use the [pinned input and isolated database setup](../README.md#how-to-run-it).
The last command rejects different question labels or episode rankings.

```sh
node experiments/memory-bench/compare-turns.mjs
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --turns > "$dir/turns.jsonl"
node experiments/memory-bench/compare-turns.mjs "$dir/turns.jsonl"
```
