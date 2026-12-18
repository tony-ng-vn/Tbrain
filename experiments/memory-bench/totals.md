# Ranking after import

Tbrain v0.148.2 computes conversation totals once per ranked search.
On a fresh synthetic import, PostgreSQL 17.11 had been scanning the same term counts once for each of 512 possible winning passages.
With statistics in place the previous reader already avoided these rescans.
The [paired results](data/totals.jsonl) compare local calls on Node 26.15.0 against 140090b.

## Why the plan matters

Every conversation had a single turn containing the same six words and a distinct number.
The queries used the word quartz or all six words.
Each row below covers 20 pairs with alternating order, identical pages and independent citation checks.
Times are medians in milliseconds.

| Statistics | Terms | Before / after | Repeat before / after |
| --- | ---: | ---: | ---: |
| Before ANALYZE | 1 | 52.327 / 1.878 | 54.486 / 2.394 |
| Before ANALYZE | 6 | 403.442 / 16.985 | 407.623 / 17.206 |
| After ANALYZE | 1 | 3.121 / 2.116 | 2.730 / 1.779 |
| After ANALYZE | 6 | 9.637 / 9.754 | 9.157 / 9.184 |

In a preliminary run automatic statistics collection could intervene, and the old six-word search had a 9.27 ms median but a 403 ms p95.
The controlled runs hold the import in one transaction until both readers finish.
Before statistics collection the six-word plan went from 512 scans for totals to one, plus a separate scan for rarity in both readers.
Afterward the six-word median and p95 rose slightly on both runs.
The large speedup depends on a poor plan and a broad match.

A single ASCII alphanumeric term also avoids the second per-passage text match, rank and rarity aggregation.
All candidates matched that term, so dividing the number of distinct matching conversations by its conversation count gives one.
The same holds for the passage counts used for scoped identifiers.
The reader keeps numeric division because computing the logarithm directly from an integer lost precision in a prototype.

## Public replays and scale

On 470 [LongMemEval-S pairs](selection.md) the median fell from 13.449 to 12.106 ms, and p95 from 46.939 to 41.020 ms.
346 pairs were faster.
All 6,976 ranked leads and 18,772 browsed turns matched.
A prior replay timed out on the old reader during a system sleep and was discarded.
These histories share a disposable database and roll back between questions, so dead tuples can affect absolute times.

Across [LoCoMo](windows.md) all 2,400 pages matched.
For single citations on 360 additional questions the median fell from 3.348 to 2.921 ms.
Message search on the first 120 probes went from 1.929 to 1.942 ms.
On 320 scoped pages in [ten million synthetic passages](candidate-reads.md#reproduce), the first wide sample rose from 3.626 to 5.123 ms, then fell from 2.006 to 1.681 ms on repeat.

On the [keyword fixture](keyword.md), two passes checked 360 pages and reopened 2,520 citations.
For 10,000 matches the first message median rose from 3.93 to 5.13 ms and fell from 3.58 to 3.08 ms on repeat.
The corresponding repeat conversation median fell from 4.19 to 3.34 ms.
The first reader often paid for storage reads, including on unchanged literal searches.
Across 360 two-term pairs with 1,000 matching passages, median changes were under 0.12 ms in either direction.
Both [ConvoMem pools](message-clues.md#reproduce) preserved all 35,914 ranked positions for 720 questions and reopened 6,622 and 6,404 distinct citations respectively.
The [published ConvoMem report](https://github.com/neruok/memsystem-pi/blob/f78932a46cb6a06882b76bb7676d74cea415e55b/docs/convomem-workload-evaluation-summary.json) matched its pinned bytes on December 17, 2026.
The [Attemory result](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md#benchmark-results) still listed 0.9638 at five.
No competitor or hosted service was timed.

## Reproduce

Use the isolated [scale setup](candidate-reads.md#reproduce), the [keyword index](keyword.md) and the public [selection inputs](selection.md#reproduce).
Keep the public histories and raw output outside the checkout.

```sh
set -eu
base=$(mktemp -d)
git archive 140090b package.json scripts/lib scripts/brain.mjs | tar -x -C "$base"
ln -s "$PWD/node_modules" "$base/node_modules"
cd experiments/memory-bench
for pass in 1 2; do node totals.mjs "$base"; done
node episodes.mjs "$dir/s.json" --selection "$base" > "$dir/replay.jsonl"
python3 selection.py < "$dir/replay.jsonl"
node windows.mjs "$base" "$dir/locomo10.json" "$dir/probes.jsonl" "$socket_dir" "$port" candidates
for pass in 1 2; do node keyword-scale.mjs "$socket_dir" "$port" "$base"; done
node candidate-reads.mjs "$base" "$socket_dir" "$port"
```
