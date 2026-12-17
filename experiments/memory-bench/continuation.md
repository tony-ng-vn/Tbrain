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

## First-page work in v0.128.2

A term has the same rarity in every episode it appears in.
Only episode totals need per-episode mention counts.
Message scoring now carries the speaker with each match and reads indexed word counts only for dialogue turns in the leading five.
Questions about the user's experiences can still require the original text to score every eligible user turn.

An early attempt to join back to the candidate list raised the median first message page from 3.52 to 7.55 ms on the same 300 questions.
We rejected it.
The next trial let PostgreSQL look up personal details twice, once for sorting and again for scoring.
Materializing the score prevents that duplicate work.

On the ten-million-passage fixture, we inspected PostgreSQL 17 plans for the first two compact message hits with an empty ranking cache.
The table counts primary key lookups on evidence during ranking, excluding the original match scan and the three final passage reads.
The scoped queries use the episode returned by exact search for `item1279421`.

| Query | v0.128.1 | v0.128.2 |
| --- | ---: | ---: |
| Scoped project | 200 | 5 |
| Scoped my project | 200 | 28 quotes and 5 word counts |
| topic402 | 512 | 5 |
| my topic402 | 512 | 73 quotes and 5 word counts |

These lookups are only part of the cost.
A broad search still needs to inspect matching rows before it can rank the shortlist.
On an all-user corpus a personal question can require more lookups than before.

We repeated the [six ConvoMem samples](messages.md#reproduction) with v0.128.2.
The 2,358 scored questions reproduced the saved v0.128.0 rankings byte for byte across both modes, with 34,818 citation checks.
The published sample still meets 24 of 52 numerical thresholds.
There is no new competitor comparison here.

### Paired timings on the final code

Use the same commands above, replacing the control checkout with be3b34a for v0.128.1.
The [paired results](data/page-work.jsonl) list the control first in each array.
Each row below uses the same 300 public questions and 298 continuations per mode.
The timer measures local storage calls in milliseconds.

| Search against v0.128.1 | First page median | Both median | Both p95 | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| Messages | 3.517 / 2.759 | 4.132 / 3.395 | 7.535 / 5.205 | 293/298 |
| Grouped | 3.859 / 3.607 | 4.479 / 4.254 | 7.866 / 6.487 | 261/298 |
| Episodes | 3.158 / 2.882 | 3.670 / 3.459 | 6.957 / 5.590 | 276/298 |

Message first pages improved on 296 of 300 questions.
Median second pages changed little, with grouped and single-episode searches slower by 0.006 and 0.001 ms respectively.

We also measured both changes together against de74557 (v0.128.0), once before and once after the comparison above.
An intermediate trial before fixing duplicate quote reads measured 6.613 / 3.288 ms at the median for message pairs.
On the final code the two runs measured 7.313 / 3.714 and 6.933 / 3.369 ms (1.97x and 2.06x).
Every message pair improved in both runs.
The corresponding p95 values were 14.156 / 5.726 and 13.980 / 5.538 ms.
The median does not reliably clear 2x, even against this internal baseline.

### Ten million passages against v0.128.1

We ran the scale command alongside other tests in separate databases on the same cluster, then repeated it after those tests finished.
Writes elsewhere on the cluster can invalidate the snapshot used for continuation.
Both runs verified all 400 citations.

| Query and conditions | Both median | Both p95 | Faster pairs |
| --- | ---: | ---: | ---: |
| Scoped, other tests active | 27.739 / 3.815 | 37.920 / 4.736 | 20/20 |
| Scoped, quiet | 19.869 / 2.170 | 23.000 / 2.456 | 20/20 |
| Broad, other tests active | 54.261 / 30.504 | 1099.240 / 1123.379 | 10/20 |
| Broad, quiet | 41.955 / 18.642 | 848.215 / 810.450 | 10/20 |

The broad p95 regressed under load and the median is sensitive to which version read first.
The large scoped improvement also depends on what is already in memory.
To check that effect, we ran a two-hit search without a ranking cache on both versions immediately before each scoped pair, first for `project`, then separately for `my project`.
Only the timed pair shared a ranking cache within a version.
On the quiet cluster, scoped medians were then 2.378 / 2.109 and 2.141 / 2.006 ms, with 19 and 20 faster pairs respectively.
With other tests active, the personal question's warmed p95 rose slightly from 4.341 to 4.357 ms.
