# Agent Memory Bench on one conversation

The [published run](https://github.com/hamza-dev-tech/agent-memory-bench/blob/9be9d650a3ff853944bfc5b9e35ecd7b41e39e91/results/run-2026-09-23/RESULTS.md) used 419 turns from LoCoMo conv-26 and 120 questions.
The source calls judged answer accuracy "Recall".
It used gpt-4o-mini at temperature zero for both answering and judging.
The denominator is 92 for correct answers and 28 for adversarial refusals.
Both timing percentiles and median memory size use all 120 questions.

| System | Correct % | Refusal % | Search p50 ms | Search p95 ms | Median tokens | Ingest s/turn |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mem0 OSS | 50.0 | 92.9 | 38.3 | 44.3 | 353 | 1.516 |
| LangMem | 45.7 | 85.7 | 68.4 | 89.2 | 883 | 4.149 |
| Zep Graphiti | 37.0 | 92.9 | 163.0 | 206.4 | 212 | 3.647 |
| Letta | 52.2 | 92.9 | 317.9 | 484.8 | 503 | 0.370 |
| GoodMem baseline | 53.3 | 92.9 | 633.3 | 1122.6 | 503 | 0.280 |
| GoodMem recommended | 57.6 | 82.1 | 754.3 | 986.0 | 504 | 0.276 |
| Target | 78.8 | 96.45 | 19.15 | 22.15 | 106 | 0.138 |

Targets halve the remaining error for percentages and halve the best reported cost in each column.
This combines leaders from different rows.
The [source map](sources.md#agent-memory-bench-on-conv-26) links to the underlying records.

## Model-free retrieval on v0.124.0

The [text replay](data/probe-text.jsonl) used all 120 questions unchanged, with no embeddings or reranker.
The first four configurations use a first-page limit of ten.
All seven verify each returned ID, episode, citation pointer, speaker and text against the fixture.
The only differences between the three episode searches are the caps on passages per episode.
The question may need several messages from one conversation.

| Mode | Any support /92 | Complete /92 | Search p50 ms | Search p95 ms | Median snippet tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Literal | 16 | 13 | 0.5 | 0.7 | 0 |
| Episodes, one | 55 | 41 | 2.4 | 4.3 | 474 |
| Episodes, two | 55 | 43 | 2.8 | 4.9 | 461 |
| Episodes, five | 62 | 51 | 2.9 | 4.7 | 466 |
| One hit and one focused neighbor | 46 | 39 | 3.1 | 5.0 | 107 |
| One hit and one neighbor per side | 47 | 42 | 2.7 | 4.5 | 131 |
| One hit and two neighbors per side | 58 | 50 | 2.7 | 4.6 | 216 |

The last three use episode search with limit one.
The longest formatted turn has 471 characters, so the 512-character neighbor cap never clips these inputs.
Two neighbors per side recovered nine complete evidence sets missed by the five-per-episode configuration and lost ten it contained.
Combining both calls offline covered 60 of 92, including ten sets the retired passage search missed and missing ten it found.
This doubles the call budget and does not establish what a live agent would choose or how many tokens it would spend.
These are development measurements on a single conversation.

Literal search expects keywords.
It returned nothing for 93 of the 120 full questions, so its zero median has no value as a cost win.
Selecting the five-passage replay only for those empty results would raise complete support from 13 to 47.
This is a simulated retry policy, with neither live agent decisions nor tool overhead measured.
The product suggests a retry and keeps the original keyword results intact.

Starting directly with up to five passages per episode gained 11 complete sets and lost one relative to one passage per episode.
Against the [retired passage search](../../archive/local-models/memory-bench/reports/public-benchmarks/probes.md#local-retrieval-replay), it gained four complete sets and lost 13.
Those releases differ, so this does not isolate a model effect.
The median of 466 snippet tokens is 4.4 times the numeric target of 106.
The local timings exclude transport, reasoning, citation readback and formatting.
Complete evidence is a retrieval measure and cannot establish answer accuracy or refusal.

## Reproduce

The replay uses the logged questions in order and includes the session timestamp and speaker in each nonempty text turn.
The database contains only public fixture turns.
The 2026-12-17 replay used local PostgreSQL 17 and verified the public probe log still matched the pinned SHA-256.
Run one unrelated warmup query per mode, rotate the mode order on each question and time each search separately without a ranking cache.
Estimate context tokens as the nearest even integer on ties when dividing the Unicode character count of newline-joined snippets by four.
This excludes citation metadata and instructions.
The scorer takes the two middle token counts and truncates their mean, and takes sorted latency positions 60 and 113 counting from zero.

Run `node experiments/memory-bench/probe-bench.mjs` to score stored positions offline.
For a fresh replay use the [local PostgreSQL setup](README.md#how-to-run-it) and run from the project root.
The runner checks both file hashes and recomputes the six published rows, questions and turn lengths before opening a disposable database.

```sh
dir=$(mktemp -d)
curl -fsSL https://raw.githubusercontent.com/snap-research/locomo/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376/data/locomo10.json -o "$dir/locomo10.json"
curl -fsSL https://raw.githubusercontent.com/hamza-dev-tech/agent-memory-bench/9be9d650a3ff853944bfc5b9e35ecd7b41e39e91/results/run-2026-09-23/probes.jsonl -o "$dir/probes.jsonl"
node experiments/memory-bench/probe-bench.mjs "$dir/locomo10.json" "$dir/probes.jsonl" > "$dir/replay.jsonl"
node --input-type=module -e 'import {textSummary} from "./experiments/memory-bench/probe-bench.mjs"; import {readFileSync} from "node:fs"; console.table(textSummary(readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse)))' "$dir/replay.jsonl"
```
