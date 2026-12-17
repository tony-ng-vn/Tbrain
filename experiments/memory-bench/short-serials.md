# Exact search for short serial numbers

On December 17, 2026, v0.144.1 extended the [serial ID lookup](exact.md#serial-ids-in-v01251) to three, four and five digits after at least three ASCII letters.
The existing 64-row probe keeps the full pattern unless the prefix looks common and the suffix looks rare.
The suffix preserves the last two letters and all digits.
It only narrows potential matches.
The original case-sensitive substring, visibility checks and ID order still decide the page.
No new index or operator action is required.

## Why three digits need a separate plan

In a trial on PostgreSQL 17, the full pattern for `topic458` touched 12,362 trigram index buffers.
Simply searching for `ic458` instead sometimes led PostgreSQL to scan in UUID order to satisfy the limit.
One such lookup took 2.8 seconds.
Keeping the final sort and limit outside the suffix scan with `offset 0` let the planner use the trigram index, touching 365 index buffers and the same 10,025 heap pages as the full pattern.
The lookup still verifies the entire string.
This change does not force the planner to choose an index on other data.

## Paired searches on ten million passages

The [recorded comparison](data/short-serials.jsonl) used the same synthetic database and indexes as [deep exploration](deep-pages.md).
Each query requested forty exact previews.
For the first three groups half the searches started at offset five.
The control was 1421c06.
Twenty distinct inputs per group ran in alternating order, then repeated with the opposite arm first.
These are local handler times in milliseconds on an open read-only connection.
We did not clear OS or database caches.

| Prefix | Digits | First median, old / new | Repeat median, old / new | New faster out of 40 |
| --- | ---: | ---: | ---: | ---: |
| topic | 3 | 227.227 / 17.980 | 101.226 / 14.012 | 30 |
| track | 4 | 86.180 / 11.124 | 87.051 / 6.571 | 37 |
| case | 5 | 60.036 / 5.975 | 60.811 / 6.071 | 40 |
| item | 7 | 5.517 / 5.593 | 5.560 / 5.567 | 21 |

For topics, only ten of the first twenty pairs were faster and p95 remained high at 807.62 ms versus 881.16 ms.
Repeat p95 was 25.81 ms versus 105.71 ms.
The seven-digit control already used the suffix optimization.
There is no demonstrated gain for those IDs.

## Public transfer and cost

On the fourth set of 2,000 sessions in the [verified LongMemEval-S file](compact-keyword.md), we extracted every distinct word matching the new format.
The 24 queries were repeated with reversed order in another disposable database.
All started at offset zero.
Only seven of 48 pairs improved.
Median time increased from 19.24 to 19.57 ms and from 20.63 to 21.40 ms.
The sample and additional SQL planning can cost more than they save on rare prefixes.
The ordinary long-passage checks also remain in place.

All 208 paired responses matched, including preview offsets and pagination.
We separately reopened 4,908 returned positions by ID and offset, checking episode, role and exact text.
Timings exclude those reads, network, model and serialization costs.
The [current Agent Memory Bench log](https://github.com/hamza-dev-tech/agent-memory-bench/blob/main/results/run-2026-09-23/probes.jsonl) still matched the [pinned hash](probe-bench.mjs) on December 17.
Its natural-language workload is different and these ID timings do not establish a competitor win.

## Reproduction

Use a checkout of 1421c06 with dependencies for the control.
Use the isolated loopback [test setup](README.md#how-to-run-it) with the default reader settings and the separate indexed ten-million-passage fixture.

```sh
set -eu
cd experiments/memory-bench
node short-serials.mjs "$control" "$socket_dir" "$port"
node short-serials.mjs "$control" "$socket_dir" "$port" --reverse
node short-serials.mjs "$control" --public "$dir/s.json"
node short-serials.mjs "$control" --public "$dir/s.json" --reverse
```
