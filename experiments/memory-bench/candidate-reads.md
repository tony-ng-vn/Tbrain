# Reusing candidate passages

Tbrain v0.147.1 removes repeated database reads during citation ranking.
The largest gain over 3e27e7e came from asking a personal question with up to five hits per conversation on ten million short synthetic passages.
On the repeat pass the median dropped from 15.59 to 4.62 ms (3.37x).
It was faster in all 60 pairs across both passes.
The improvement did not generalize to neutral questions or single citations.

## What was removed

On `my track2000 case2000`, PostgreSQL read the evidence table once to find eligible passages.
The previous ranking plan also ran 74 evidence index lookups for messages, 11 for single citations and 512 for grouped citations.
The new plans had zero extra lookups in each case.
This excludes fetching the final page and verifying its sources.

Message and grouped searches carry a numeric citation preference from each candidate through scoring.
A term's rarity adjustment is computed once per term.
Single citations defer checking wording until the page is chosen.
Checking all candidates early took 14.93 vs 9.74 ms in a stress trial with 640 one-message episodes, each a user saying quartz followed by 389 copies of opal and a serial number.
The final version took 10.42 vs 10.39 ms in a fresh 12-pair run for `my opal quartz`.
Joining every grouped passage back to the candidate list also failed, raising the median on 360 focused public searches from 5.07 to 11.05 ms.

## Paired measurements

These are local storage calls on Node 26.15.0 and PostgreSQL 17, excluding network transport to a hosted service and model calls.
Each cell gives the old and new median in ms for 30 queries.
The repeat pass reverses which reader goes first per query.
Neither pass controls the OS cache.

| Search | First pass | Repeat |
| --- | ---: | ---: |
| Personal messages | 5.892 / 3.019 | 3.560 / 2.981 |
| Personal single | 3.807 / 3.888 | 3.686 / 3.861 |
| Personal grouped | 31.812 / 4.710 | 15.591 / 4.622 |
| Neutral messages | 3.021 / 2.996 | 2.889 / 2.961 |
| Neutral single | 3.727 / 3.893 | 3.641 / 3.783 |
| Neutral grouped | 4.182 / 4.366 | 4.125 / 4.362 |

All 360 pages agreed and all 3,600 citations reopened with the same ID, episode, role and text.
[First-pass p95](data/candidate-reads.jsonl) exceeded 100 ms in several groups on either reader, including a regression from 4.65 to 107.87 ms for personal single citations.
The cause of those outliers is unresolved.
The repeat grouped personal p95 fell from 19.38 to 7.30 ms, while personal messages rose from 4.96 to 6.27 ms.

Across [2,400 LoCoMo page pairs and 320 scoped synthetic pairs](data/candidate-windows.jsonl), responses matched with 100,937 public and 40,390 synthetic passage checks.
On the additional 360 public questions the focused grouped median moved from 5.056 to 5.013 ms, single citations from 3.415 to 3.529 ms and messages from 2.444 to 2.489 ms.
Scoped synthetic medians rose by up to 0.083 ms.

Both [ConvoMem pools](message-clues.md) reproduced all 35,914 ranked positions across 720 questions, reopening 6,622 and 6,404 distinct citations respectively.
The original pool reproduced all 98 recorded metrics.
The [published comparator](https://github.com/neruok/memsystem-pi/blob/f78932a46cb6a06882b76bb7676d74cea415e55b/docs/convomem-workload-evaluation-summary.json) was unchanged on December 17, 2026.
Tbrain remains at 235 top-ten hits against the 284 target on that pool.
No other system was timed.

## Reproduce

Use the isolated setup and public inputs from [windows](windows.md#reproduction).
For the scale fixture use a disposable database named tbrain_ten_million with the indexed brain_dev schema.
For i from 0 through 9,999,999, use PostgreSQL UUIDs from `md5('hit'||i)` for passages and `md5((i/200)::text)` for episodes with integer division.
Use speaker tony every seventh row starting at zero and assistant otherwise.
Use the text `project topic{i%1000} track{i%10000} case{i%100000} item{i}` with each expression replaced by its decimal value and append ` ceramic` when i is divisible by 100.
Set the start offset to 100 times the position within the episode.
Run the following from the repository root, with the socket and port pointing to that fixture.

```sh
set -eu
base=$(mktemp -d)
git archive 3e27e7e package.json scripts/lib scripts/brain.mjs | tar -x -C "$base"
ln -s "$PWD/node_modules" "$base/node_modules"
node experiments/memory-bench/windows.mjs "$base" "$dir/locomo10.json" "$dir/probes.jsonl" "$socket_dir" "$port" candidates
node experiments/memory-bench/candidate-reads.mjs "$base" "$socket_dir" "$port"
```

Repeat the [two-pool comparison](message-clues.md#reproduce) with 3e27e7e as the control and compare the ranks arrays for every question.
