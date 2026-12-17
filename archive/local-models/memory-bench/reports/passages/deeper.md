# Personal evidence after the first ten results

With local hybrid reranking and five messages allowed per episode, Tbrain found all labeled messages within twenty results on 426 of 470 cleaned LongMemEval-S questions.
The [v0.76.0 control](../conversation-ranking/rerank.md) found them on 416.
The first ten results stayed identical on every question.
Complete coverage at five remains 365 and at fifty remains 434.
The result at twenty cannot be compared with a competitor's result at five.

| Questions | Count | Before at 20 | After at 20 | Gains | Losses |
| --- | ---: | ---: | ---: | ---: | ---: |
| All | 470 | 416 | 426 | 11 | 1 |
| Development | 237 | 205 | 212 | 7 | 0 |
| Reserved | 233 | 211 | 214 | 4 | 1 |
| Multi-session | 121 | 100 | 105 | 5 | 0 |
| Temporal reasoning | 127 | 114 | 120 | 6 | 0 |
| Single session, assistant | 56 | 50 | 49 | 0 | 1 |

At least one labeled message appeared in the first twenty for 451 questions, up from 449.
The one lost complete hit was an assistant response.
The English heuristic can mistake an ambiguous personal question for a request about the user's own activities.
It never assigns a date, changes attribution or overrides a filter.

## What changed

We rejected a trial that used event cues to select twenty messages from forty before neural scoring for counts and timelines.
It raised complete hits at five from 183 to 189 on development but dropped from 182 to 174 on the reserved split.
Across all questions, seven improved and nine regressed.
None of the seven gains needed a message outside the original twenty.

The revised approach retains the original neural scores and first ten positions.
For personal questions, positions 11 through 40 receive a preference for user messages, especially accounts of past events.
The score is the negative natural logarithm of the current one-based rank plus 0.5 for a user message and another 0.5 for a past-event cue in its first 700 characters.
A page entirely within the first ten still needs only twenty candidates.
A later page overlapping the reordered range can require up to forty candidates and a fresh model call on a cold read.

We used the same partial q8 vectors, exact scans and local model as the control.
The database reader checked 22,879 citation readbacks.
The comparison rejects changes to labels, the first ten positions, the candidate set through forty and the order beyond forty.
The reserved split was inspected in the failed trial, so it is a regression check on a public dataset.
Abstention, generated answers and fully indexed performance remain open.

## Repeat requests

The process caches the final ID order under the database snapshot and a key that includes the exact question for reranked pages.
A repeat rechecks the snapshot and access conditions and rereads just the page and its lookahead.
An empty slice or a missing hit forces a fresh search.
A four-result test observed five passages read on a cache hit, down from twenty, and verified that a sender deletion invalidated the ranking.

In a local read-only transaction on ten million synthetic passages, we alternated v0.76.0 and the revised reader after warmup.
Four queries produced three 40-hit samples and one 24-hit sample.
For four requested results, thirty repeats per query gave 120 samples per reader.
Median time changed from 0.50 to 0.43 ms and p95 from 0.70 to 0.62 ms.
For the first two pages of twenty, ten repeats per query gave 40 samples per reader.
Median time changed from 1.17 to 1.11 ms and p95 from 1.66 to 1.70 ms.
These measurements include local search and attribution with warm caches.
They exclude external transport and follow-up reads.
Four repeated queries cannot predict performance under writes, cold inference or production traffic.

## Reproduce

Run the first command offline.
For the next two, use v0.79.0 and the [pinned input and isolated database setup](../README.md#how-to-run-it).

```sh
node experiments/memory-bench/compare-rerank.mjs --deeper
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank > "$dir/deeper.jsonl"
node experiments/memory-bench/compare-rerank.mjs --deeper "$dir/deeper.jsonl"
```
