# Reading overlapping windows once

Tbrain v0.145.1 keeps the same archive search response while cutting PostgreSQL response bytes by 52.9% for [shared focus](shared-focus.md) on 480 public questions.
The saving is between PostgreSQL and the search handler.
Agent tokens, the number of visible citations and the ranking are unchanged.

The reader previously loaded neighbors for a pagination-only match and serialized overlapping passages separately for every hit.
Each neighbor now travels once in source order with a list of signed page positions.
A negative position means that the neighbor precedes that match.
Each window still stops at its own withdrawal boundary.
An earlier trial sending UUIDs for each link reduced focused search bytes by only 26.9% on the additional conversations.

## Paired public searches

We compared commit 74cbc33 and v0.145.1 on December 17, 2026.
Both used compact episode search with up to five matches per episode on the same local PostgreSQL 17.11 snapshot, without a ranking cache.
The first sample used all 120 [logged questions](probes.md).
The other sample took questions 21 through 60 from each of the other nine [LoCoMo histories](https://github.com/snap-research/locomo/tree/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376), including adversarial questions.
These public inputs have been used for development.

| Sample | Request | Median ms before / after | p95 ms before / after | Faster pairs |
| --- | --- | ---: | ---: | ---: |
| Logged | One hit, one per side | 2.948 / 2.883 | 4.195 / 3.984 | 111 / 120 |
| Logged | Five hits, five focused extras | 4.695 / 3.570 | 6.215 / 4.776 | 120 / 120 |
| Logged | Ten hits, twelve per side | 6.841 / 3.381 | 8.103 / 4.426 | 120 / 120 |
| Additional | One hit, one per side | 4.177 / 4.111 | 6.035 / 5.952 | 290 / 360 |
| Additional | Five hits, five focused extras | 5.809 / 4.694 | 7.732 / 6.478 | 360 / 360 |
| Additional | Ten hits, twelve per side | 7.860 / 4.524 | 9.579 / 6.214 | 360 / 360 |

The small window saved little time because the reader still has to rank the matches.
It was slower in 79 of 480 pairs.
For the widest request, total database response bytes fell 54.4%.
All 1,440 pairs returned equal pages, including pagination, excerpts and citation IDs.
We also checked 91,382 passage occurrences against the original fixture.

## Ten million passages

We asked for a common word within each of two sets of 40 different synthetic 200-passage episodes using message search.
The first set was used while developing the change.
The second set was selected separately.
We read each episode for verification before measuring the searches, so neither set represents a controlled cold start.

| Second set | Median ms before / after | p95 ms before / after | Faster pairs |
| --- | ---: | ---: | ---: |
| Focused, first pass | 4.487 / 2.202 | 13.381 / 11.210 | 20 / 40 |
| Wide, first pass | 4.002 / 2.252 | 7.913 / 6.489 | 22 / 40 |
| Focused, reverse order repeat | 2.290 / 1.845 | 2.449 / 2.019 | 40 / 40 |
| Wide, reverse order repeat | 2.692 / 1.905 | 2.776 / 2.074 | 40 / 40 |

The first pass was sensitive to execution order.
The lower median there does not establish a consistent twofold speedup.
Across both sets and both passes, focused database response bytes fell 56.8% and wide bytes fell 61.5%.
All 320 pairs agreed, with 40,390 ID and text checks against source rows.

## Reproduction

Use the [isolated setup and pinned files](probes.md#reproduce) and the separate [synthetic fixture](episode-scope.md).
From the repo root, extract the old reader beside a link to the current checkout dependencies.

```sh
base=$(mktemp -d)
git archive 74cbc33 package.json scripts/brain.mjs scripts/lib | tar -x -C "$base"
ln -s "$PWD/node_modules" "$base/node_modules"
node experiments/memory-bench/windows.mjs "$base" "$dir/locomo10.json" "$dir/probes.jsonl" "$socket_dir" "$port"
```

The [aggregate results](data/windows.jsonl) list control first and candidate second.
The runner alternates the first reader for each pair, times the full local storage call with Node 26.15.0 and measures incoming bytes on the same PostgreSQL connection.
Percentiles use nearest rank.
The replay verified the six reference rows from the [published probes](https://github.com/hamza-dev-tech/agent-memory-bench/blob/9be9d650a3ff853944bfc5b9e35ecd7b41e39e91/results/run-2026-09-23/probes.jsonl).
The main branch probe log matched the pinned file on the measurement date.
This measures local reads, excluding hosted transport, tool serialization and model calls.
No competing system was timed, and these results do not establish an external lead.
