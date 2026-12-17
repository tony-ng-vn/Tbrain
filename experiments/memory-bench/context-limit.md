# Sharing nearby messages across a search page

A question can match the message right before the answer.
With a ten-passage allowance, try five ranked matches and up to five neighbors for conversational questions.
Keep ten ranked matches when the evidence may be spread across unrelated conversations.
Set `context_limit` only when gaps are acceptable and verify the cited messages before quoting.

## Additional conversations

We chose the settings on one public conversation and then ran them unchanged on 1,208 non-adversarial questions in the other nine [LoCoMo histories](https://github.com/snap-research/locomo/tree/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376).
We skipped the first 20 questions of each because they were used in the [compact-page study](compact.md).
These public histories have appeared in earlier experiments, so this comparison only tests whether the policy transfers across conversations.
Nine questions had empty or unavailable evidence labels and remain in the denominator.
Complete coverage requires at least one labeled turn and every labeled turn in the response.

| Ranked + extra | Any | Complete | Gained / lost vs ten | Snippet tokens | JSON bytes | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 + 0 | 886 | 731 | 0 / 0 | 478 | 3,563 | 4.74 / 9.18 |
| 5 + 5 | 947 | 820 | 136 / 47 | 456 | 3,641 | 5.36 / 9.74 |
| 10 + 10 | 1,039 | 916 | 185 / 0 | 895 | 6,721 | 5.95 / 10.26 |
| 5 + all within radius | 1,024 | 897 | 193 / 27 | 1,046 | 6,661 | 5.31 / 9.80 |

Five plus five improved complete coverage in every additional history, from three to 21 net questions per history.
Its smaller median snippet count came with slightly larger JSON responses and higher latency than ten ranked hits.
Ten plus ten kept every ranked hit and returned more evidence, at nearly twice the snippet cost.
All four options remain available.
The radius is two messages per side whenever context is requested.
Without a page limit on context, overlapping windows can repeat passages.

## Development conversation

The 120 [Agent Memory Bench questions](probes.md) include 92 non-adversarial questions, two with no labeled support.
All 120 count toward cost and time.
Five plus five gained 14 complete sets and lost four relative to ten ranked hits, moving from 51 to 61.
Ten plus ten reached 70 with no losses.
Median snippet estimates were 466, 472 and 919 respectively, all above the numeric target of 106.
The full five-hit windows covered 68 with a median of 1,102.
No reader or judge ran here, so these coverage counts cannot establish answer accuracy or refusal rates.
The [published probes](https://github.com/hamza-dev-tech/agent-memory-bench/blob/9be9d650a3ff853944bfc5b9e35ecd7b41e39e91/results/run-2026-09-23/probes.jsonl) still reproduced all six reference rows on 2026-12-17.

## Reproduction

Use the [pinned files and disposable loopback setup](probes.md#reproduce) with PostgreSQL 17 and Tbrain v0.126.0.

```sh
node experiments/memory-bench/context-limit.mjs "$dir/locomo10.json" "$dir/probes.jsonl" > "$dir/context-limit.jsonl"
```

Every query uses compact episode search with up to five hits per episode.
The script rotates execution order after warming each configuration and times the storage call with no result cache.
It checks IDs, episode, text, speaker, positions and ranked match parity.
It opens each distinct returned passage once per question outside the timers, totaling 31,279 checks.
The [results](data/context-limit.jsonl) store aggregates and digests of the ordered IDs.
Snippet tokens follow the upstream character estimate with median truncated to an integer.
Bytes measure the median serialized search response without the transport envelope.
Timings exclude remote calls and use the nearest zero-based index to `percentile * (n - 1)`, as in the probe replay.

A separate local scale check used the 20 serial IDs from the [ten-million-passage comparison](exact.md#serial-ids-in-v01251).
Each compact exact search used limit five and two neighbors per side, alternating which version went first.
Setting the context limit to two retained each anchor and its immediate neighbors.
All 60 ID and text reads matched.
Nearest-rank median search time rose from 9.88 to 10.44 ms and p95 moved from 22.44 to 20.98 ms.
The limit applies after retrieving visible windows, so it does not reduce database reads.
