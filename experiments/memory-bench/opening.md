# Opening the first passage of a conversation

When a relevant turn is a follow-up, the first message can explain what the conversation was about.
The optional [opening flag](../../docs/tbrain.md#check-how-a-conversation-started) in v0.144.0 retrieves that passage alongside the original citation.
A surrounding exchange can be more useful for a local correction.
Request more direct matches instead when a different conversation may contain missing evidence.

## Labeled turns on LongMemEval-S

We used all 470 non-abstention questions in the [verified cleaned histories](episodes.md) on December 17, 2026.
Each search used episode mode with up to five hits per episode and the [frozen hints](hints.md).
The first three policies returned the same first five matches.
The fourth allowed ten matches.
We used the cited view with 4,000 UTF-16 units per passage.
Every response was checked against the fixture for ID, episode, source, speaker role and text slice.
The opening was checked against the first stored nonblank turn of each matched session.

| Policy | Distinct passages within questions | Labeled turns found out of 886 | Complete questions out of 470 | Response tokens |
| --- | ---: | ---: | ---: | ---: |
| Five direct matches | 2,350 | 698 | 333 | 724,044 |
| Five plus openings | 3,348 | 749 | 364 | 866,620 |
| Five plus one neighbor per side | 5,949 | 706 | 341 | 2,392,768 |
| Ten direct matches | 4,695 | 784 | 389 | 1,490,380 |

[Split results](data/opening.jsonl) count all labeled turn IDs found, including partial passages.
A complete set requires every turn marked `has_answer`.
It does not establish that the displayed excerpts alone contain every needed word.
The counter uses o200k_base on one compact JSON response per question, excluding requests and transport.

Openings used 63.8% fewer tokens than adjacent messages and gained 29 complete sets while losing six.
Against ten direct hits they gained 15 and lost 40.
Against five alone they cost 19.7% more tokens, gaining 31 sets without losses.
On 233 reserved questions they gained 18 and lost five against adjacent messages.
Development trials explored speaker cues, ordering and bounded neighbor windows.
The reserved questions were previously used in other experiments, so this is transfer evidence within a familiar dataset.

The [Attemory adapter](https://github.com/AttemorySystem/attemory/blob/603c03afa9a04e48b778922eae156a0024752f37/benchmarks/LongMemEval.md#12-turn-metrics) also scores labeled turns.
Its large model reports 81.70% complete at five, requiring 427 of 470 for half the remaining error.
Only the five direct hits have the same depth here.
They used extra hints, so we cannot claim a matched result.
On 32 questions at least one required session had no labeled turn.
These results are separate from [finding all sessions](deep-pages.md).

## Cost on ten million passages

Each group opened five explicit IDs in different synthetic episodes of 200 passages each.
We rotated which policy went first across thirty groups and repeated the run without flushing caches.
The [two runs](data/opening-scale.jsonl) checked 1,800 passage positions against separate reads.
The opening ID also matched an independent query ordered by source position.
Times cover the exploration handler on an open local connection and exclude input selection, serialization, separate verification reads and network time.

| Median ms | Plain | With opening | With adjacent messages |
| --- | ---: | ---: | ---: |
| First run | 0.893 | 5.099 | 3.269 |
| Repeat | 0.554 | 0.842 | 0.822 |

Openings cost more than plain reads in both runs.
Checking for redactions and sender deletions can require reading every preceding position in the episode.
This test does not predict that cost on much longer conversations or hosted storage.

## Reproduction

Use the isolated [setup](README.md#how-to-run-it) and the separate [synthetic fixture](episode-scope.md).
Pipe public responses directly into the counter.

```sh
set -euo pipefail
cd experiments/memory-bench
node episodes.mjs "$dir/s.json" --opening | uv run --no-project --with tiktoken==0.12.0 python opening.py
for run in 1 2; do
  node opening-scale.mjs "$socket_dir" "$port"
done
```
