# Searching selected conversations

Tbrain v0.139.0 lets an agent send up to 40 episode IDs from earlier results and receive one ranked page.
Use separate searches when each episode needs its own guaranteed slots or continuation offset.
An unrelated first result is a reason to look outside the selection.

## Evidence quality on public conversations

We used the same [ConvoMem files](pooled.md) on December 17, 2026.
The [upstream builder](https://github.com/neruok/memsystem-pi/blob/f78932a46cb6a06882b76bb7676d74cea415e55b/service/benchmarks/build-convomem-pilot.py) assigns each message an ID ending in conversation and message indexes.
We retained the 486 conversation boundaries but discarded the ID strings before retrieval.
All messages shared one source.
Neither persona nor task labels entered the search.
This replay uses extra structure and a second call, so it cannot replace the flat comparison.

Both arms first requested eight episode hits with the original question.
Each then asked for ten individual messages with the same question, either across the pool or within those eight episodes.
Only the returned IDs determined the selection.
We reopened 3,207 distinct citations across all calls and checked the original text.
[Per-task counts](data/shortlist.jsonl) retain losses as well as gains.

| Measure across 360 rows | Broad | Selected |
| --- | ---: | ---: |
| Relevant first message on second call | 149 | 148 |
| Any relevant message in ten | 229 | 243 |
| All evidence in ten | 201 | 218 |
| All evidence across both calls | 213 | 223 |
| Messages from a different persona on second call | 1,447 / 3,600 | 1,211 / 3,600 |

At ten, 22 rows gained a hit and eight lost one.
Assistant facts lost two complete sets across both calls, while implicit connections gained three.
The same 60 changing questions count once for current evidence and once for history.
The pool was already used in development.
Persona mismatch measures distraction within a public benchmark, not access control.
There is no answer generator or blind test here.

The separate flat v0.139.0 replay without selected IDs produced byte-identical rankings to v0.138.0 for all 360 rows, including the short pages.
All 98 aggregate values matched and 6,367 distinct citations reopened.

## Exact follow-ups on ten million synthetic passages

We first located eight or forty conversations on the [scale fixture](exact.md).
Each contained 200 short passages.
A different item identifier occurred once in the selection.
We asked for the matching passage and checked for further matches in every selected conversation.
If only the first match matters, a caller can stop earlier.

The control at 086d1b2 used the existing maximum of eight independent exact searches per explore call.
The new reader made one exact search with all the IDs.
Each arm returned the same cited text, attribution and ID in all 80 pairs.
We checked every citation against a separate read.
The control also supplies a separate page for each ID.

| Conversations | Calls before / after | Median ms | p95 ms | Median request bytes | Median reply bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| 8 | 1 / 1 | 2.27 / 1.48 | 3.00 / 2.30 | 949 / 518 | 2,788 / 2,284 |
| 40 | 5 / 1 | 9.35 / 1.94 | 16.03 / 8.52 | 4,745 / 1,766 | 8,796 / 2,284 |

The [paired observations](data/shortlist-scale.jsonl) cover 20 lists per size, each repeated in reverse order on the same local PostgreSQL 17 read-only snapshot.
At eight, 38 of 40 pairs improved and times ranged from 1.73 to 18.89 ms before and 1.03 to 3.01 ms after.
At forty, 39 of 40 improved with ranges of 8.04 to 16.88 ms and 1.49 to 9.70 ms.
Database calls account for most of the difference at forty, falling from 7.33 to 1.52 ms at the median as the reader stopped issuing five separate queries.
An experimental plan that let PostgreSQL inline the episode scan used the global primary key to satisfy result order and took 29.8 seconds under EXPLAIN ANALYZE.
The released query keeps the materialization boundary and checks exact text before copying rows.

Timing includes building JSON requests, running the in-process HTTP MCP handler and parsing responses, with a simulated grant and serial requests on one connection.
Discovery of episode IDs, independent citation verification, network latency, real authentication and model time are excluded.
The payload sizes are JSON bytes.
These results cannot establish token savings, hosted latency, speed on longer transcripts or a matched competitor win.

## Existing single-episode search

The separate single-episode control returned identical responses in all 40 pairs.
Median follow-up time changed from 1.18 to 1.24 ms, with 19 faster pairs and p95 changing from 6.09 to 3.99 ms.
This is inconclusive because the release suite overlapped part of the run.
The first unrestricted lookup took roughly 1.5 seconds without the optional trigram index.
The selection feature does not address that initial cost.

## Repeat

Use the verified files and disposable database setup from [pooled retrieval](pooled.md).
BASE is a clean copy of 086d1b2 with dependencies available.
The last two steps require the separate ten-million-passage fixture.

```sh
python pooled.py "$D" --conversations > "$D/grouped.json"
node pooled.mjs "$D/grouped.json" all 10 shortlist > "$D/pages.jsonl"
python compare-shortlist.py "$D" "$D/pages.jsonl" | diff data/shortlist.jsonl -
node shortlist-scale.mjs "$SOCKET_DIR" "$PORT" "$BASE"
node episode-scope.mjs "$SOCKET_DIR" "$PORT" "$BASE" --both-scoped
```
