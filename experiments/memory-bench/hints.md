# Agent vocabulary and scoped identifiers

On 2026-12-17, Tbrain v0.134.0 recovered every supporting session in five results for 446 of 470 LongMemEval-S questions when supplied with extra vocabulary.
The same build scored 422 with the question alone.
The difference comes mostly from the choice of words.
No vocabulary list or inference runs in the product.

## What improved

Each replay searched the same [cleaned histories](episodes.md) with the same result limit.
The extra words came from two separate fixtures.
The [fixed list](data/episode-hints.json) was written after examining development misses.
It matched 53 development questions and 18 reserved questions.
On the reserved split it produced no net gain at five with hints and one loss with ordinary appending.

In the second replay, a frontier agent supplied [individual alternatives](data/agent-hints.json) for 66 of the 233 reserved questions using question text, without consulting their individual outcomes or passages for that step.
This replaced the fixed list on the reserved split only.
The agent had seen aggregate scores, some questions in earlier runs and the development misses.
This is an exploratory result, not a blind evaluation of a repeatable agent policy.
The vocabulary and 0.7 weight were frozen before scoring the individual alternatives.

| Second replay | All at 5 | Any at 5 | All at 10 | Any at 1 | All at 5 gained / lost |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original question | 422 | 459 | 449 | 428 | - |
| Append the words | 445 | 465 | 461 | 430 | 27 / 4 |
| Pass the words as hints | 446 | 466 | 462 | 431 | 26 / 2 |

With hints the development split went from 212 to 228 of 237 and the reserved split went from 210 to 218 of 233.
Appending tied hints at five on the reserved split, with nine gains and one loss each.
At ten, hints recovered 229 reserved sets and appending recovered 228.
The 351 unexpanded cases reuse their original search across all arms.
The replay checked 7,040 returned passages against original text and role, up to the 4,000 character read limit.
The unassisted top ten matched the saved control on every question.

[Attemory](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md#benchmark-results) reports 96.38% at five with its 9B model.
Half the remaining error requires 462 complete sets **at five**, leaving a gap of 16 even with this extra input.
The two workflows have different inputs, and agent time and tokens are unmeasured.
Neither the citation checks nor session coverage establishes answer quality.

## Searching within one conversation

In a synthetic database of ten million passages, each of 100 selected episodes contained a common word and a unique target code.
We searched for `project` plus the code, once as ordinary words and once with the code as a hint.
The original speaker preference could put a generic user message above a more specific assistant message because every term occurred in exactly one episode.
Measuring rarity across matching passages when a term contains a letter immediately followed by a digit recovered the right first result in all four cases below.

| Mode and input | Previous first hits | New first hits | New local p50 / p95 ms |
| --- | ---: | ---: | ---: |
| Episodes, appended | 14 | 100 | 1.51 / 1.82 |
| Episodes, hints | 14 | 100 | 1.51 / 1.79 |
| Messages, appended | 14 | 100 | 1.29 / 1.42 |
| Messages, hints | 14 | 100 | 1.28 / 1.40 |

The same 100 targets were reused in each row, with a known episode ID and alternating input order.
All 400 first results were reopened and checked.
Times cover search on an open PostgreSQL 17 connection, excluding readback, network transport and agent work.
They cannot predict an unscoped lookup or a production percentile.

A broader trial applying passage rarity to every scoped follow-up lost four top-five episode hits and two net first hits in message mode.
Matching digits and letters in either order still lost one episode first hit on an ordinal number.
The narrower rule preserved every hit at one, three and five in both modes on 470 public follow-ups.
This diagnostic searched the first unassisted session again and checked for any turn marked `has_answer`.
Only 418 selected sessions contained a marked turn.
Message hits were 306, 387 and 405, and episode hits were 317, 397 and 408.
These questions informed the rule and do not establish generalization.

## Reproduce

Use the [isolated setup](README.md#how-to-run-it) and the [synthetic scale fixture](episode-scope.md).
The scale reader requires a local socket and opens a read-only connection.
For the scoped control run the same benchmark files against the search code from e0fb0c2, saving its follow-up output as before.jsonl.

```sh
cd experiments/memory-bench
for arm in hints agent-hints; do
  node episodes.mjs "$dir/s.json" "--$arm" > "$dir/$arm.jsonl"
  node compare-hints.mjs "$dir/$arm.jsonl"
done
node episodes.mjs "$dir/s.json" --follow > "$dir/after.jsonl"
node compare-follow.mjs "$dir/before.jsonl" "$dir/after.jsonl"
node hint-scale.mjs "$socket" "$port"
```
