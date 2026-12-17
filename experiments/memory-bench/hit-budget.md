# Sharing a first page across leads

On December 17, 2026 we compared three ways of splitting a result allowance between queries in v0.133.0.
The default still respects independent limits.
Use the optional `hit_budget` in `explore_archive` for a bounded first look, then follow each page's own continuation.

Each nonempty search receives its first result.
A message's remaining priority is its score divided by its page leader's score, then divided by its position on that page.
Other modes use reciprocal position alone.
This keeps a contiguous prefix for every search without comparing raw scores between different queries.
Early positions break ties, then input order.
The cap applies before shared passages and source metadata are combined.

## Public replay

The [nine ConvoMem samples](data/convomem-files.json) contain 3,542 questions with identifiable evidence.
We kept their original order within each sample, grouped up to eight at a time and isolated each question in a separate source.
The fixed control returned up to two or five hits per query.
The even control distributed spare slots in rounds using the independent rankings.
The shared policy used the same number of actual hits as the even control, with up to ten per query.
The first eight samples were available during development.
The ninth was fetched after the policy was chosen.

| Allowance per query | Policy | Hits returned | Complete sets | Mean precision | Pooled precision |
| --- | --- | ---: | ---: | ---: | ---: |
| 2 | Fixed | 7,069 | 2,906 | 47.77% | 47.80% |
| 2 | Even | 7,084 | 2,907 | 47.71% | 47.71% |
| 2 | Shared | 7,084 | 2,931 | 55.58% | 48.14% |
| 5 | Fixed | 17,398 | 3,197 | 21.43% | 21.22% |
| 5 | Even | 17,710 | 3,204 | 21.16% | 20.88% |
| 5 | Shared | 17,710 | 3,242 | 23.25% | 21.11% |

Complete means every labeled message was present on the first page.
Mean precision weights questions equally, with zero for empty pages.
Pooled precision divides total relevant hits by total returned hits.
It fell slightly against fixed pages at five.

Against fixed pages, the two-slot policy gained 76 complete sets and lost 51.
At five it gained 47 and lost two.
On the previously unused 411-question sample the two-slot policy broke even with seven gains and seven losses.
At five, complete sets rose from 373 to 380 without losses.
All 6,881 checks of shortened pages recovered the rest of the independent top ten in order.
We checked source, episode, original slice and speaker for selected passages.
See the [per-sample results](data/hit-budget.jsonl).

Question grouping affects allocation.
An agent may read a different number of characters or tokens even at identical hit counts.
The [publisher's report](https://github.com/Markgatcha/memos/blob/a2e30a68004fa5746297387bbee82e3f1966f558/docs/artifacts/convomem-525-retrieval.json) on main still matched the pinned digest.
It scores individual questions, so this batch experiment earns no additional competitive wins.

## Ten million synthetic passages

We alternated the two actual tool policies over twenty groups of eight episode-scoped searches per allowance using one connection to local PostgreSQL 17.
Each query used a different known episode with either a common term or a common term and a unique identifier.
Timers excluded finding the episode, external transport and comparing each result with a separate ten-hit control.
All 2,240 checked positions matched on ID, text and episode.
The [recorded timings](data/budget-scale.jsonl) show added cost.
At two, median latency increased from 10.19 to 10.93 ms while p95 fell from 17.96 to 15.67 ms.
At five, median increased from 8.48 to 8.91 ms and p95 from 8.97 to 9.20 ms.
The shared policy was faster in ten and one of the twenty pairs respectively.
The fixture uses unlogged evidence and archive message tables and does not exercise global substring lookup.

## Reproduction

Use a disposable loopback cluster and the [pinned downloads](messages.md#reproduction).
The sample manifest now includes a ninth file set.
Run the scale check only on the separate synthetic database with the same item IDs as the [exploration comparison](explore.md#reproduction).

```sh
set -eu
for sample in published second third fourth fifth sixth seventh eighth ninth; do
  node experiments/memory-bench/convomem.mjs "$dir" "$sample" --budget
done
node experiments/memory-bench/budget-scale.mjs "$socket_dir" "$port"
```
