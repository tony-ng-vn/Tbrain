# Continuing a search

A short first page helps an agent decide whether to keep reading or refine the query.
With a shared ranking cache, v0.128.1 keeps up to 41 ordered IDs per entry so the next call can request a different number of passages.
A block covers 21 starting offsets, a page of up to 20 and one lookahead row.
The existing limit is 128 entries.
The first call does extra work even when the caller stops.
Only IDs and the database snapshot stamp survive between calls under a hashed key.
A different server, changed snapshot or different filters can require ranking again.

## Public conversations

On 2026-12-17 we used the 120 [logged probes](probes.md#reproduce) for the first LoCoMo conversation and the first 20 questions for each of the other nine.
Each version started with a fresh cache per question and requested two compact hits, then up to eight more at the returned offset.
Two questions per mode had no second page.
Grouped search allowed five hits per episode.
The table shows nearest-rank medians in milliseconds, with v0.128.0 first.

| Search | First page (300) | Next page (298) | Both (298) | Both p95 |
| --- | ---: | ---: | ---: | ---: |
| Messages | 3.331 / 3.476 | 3.394 / 0.568 | 6.724 / 4.109 | 12.795 / 7.724 |
| Grouped | 3.694 / 3.792 | 3.760 / 0.582 | 7.526 / 4.477 | 14.863 / 7.945 |
| Episodes | 3.016 / 3.091 | 3.062 / 0.525 | 6.111 / 3.694 | 12.432 / 6.795 |

All 894 continuations were faster in the [initial run](data/continuation.jsonl).
All ordered responses matched the control, including offsets.
The combined hits matched a separate uncached ten-result search.
We checked 8,910 hits against the fixture and reopened the first citation on each continuation.
The timer includes storage calls on one open PostgreSQL 17 connection with alternating version order and no concurrent fixture writes.
It excludes readback, network, authentication and agent reasoning.
It does not measure answer quality or establish a competitor win.

## Ten million synthetic passages

We used the [short synthetic fixture](exact.md) with 20 distinct episodes for a scoped search for `project` and 20 broad topic queries.
Both versions returned the same two pages for all 40 questions and all 400 citations reopened with matching IDs and text.

| Messages | First page median | Next page median | Both median | Both p95 | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Scoped | 1.971 / 1.939 | 1.720 / 0.611 | 3.741 / 2.547 | 4.459 / 3.628 | 19/20 |
| Broad | 20.528 / 16.788 | 14.979 / 1.139 | 34.306 / 17.927 | 788.356 / 761.703 | 10/20 |

The broad total is sensitive to which version reads first.
In separate query plans during other local tests, `topic617` and `topic402` each touched 10,099 heap pages to return 10,000 candidates before the shortlist.
Running each query again reduced execution time from 1,587 to 29 ms and 1,434 to 15 ms, respectively.
The experiment did not flush system caches.
Do not infer a broad first-page improvement from the medians.

In the [repeat run](data/continuation-repeat.jsonl), all 894 public and 40 synthetic second pages were again faster.
The public message pair took 6.584 / 3.907 ms at the median.
Scoped pairs lost most of their advantage at 3.427 / 3.400 ms with a slightly worse p95 of 30.243 / 30.673 ms.
Broad pairs took 36.361 / 16.879 ms at the median but only ten of twenty were faster.

## Reproduction

Use the [public fixture downloads](probes.md#reproduce) and the [disposable database setup](README.md#how-to-run-it).
Set `control` to a separate checkout of de74557 with dependencies installed.
The scale command needs the Unix socket directory and port of the disposable ten-million-passage fixture.
It runs in read-only mode.

```sh
node experiments/memory-bench/continuation.mjs "$dir/locomo10.json" "$dir/probes.jsonl" "$control"
node experiments/memory-bench/continuation.mjs --scale "$socket_dir" "$control" "$port"
```
