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
The [source map](../sources.md#agent-memory-bench-on-conv-26) links to the underlying records.

## Model-free retrieval on v0.123.0

The [text replay](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/probe-text.jsonl) used all 120 questions unchanged, with no embeddings or reranker.
The same first-page limit of ten and source checks apply.
The only differences between the three episode searches are the caps on passages per episode.
The question may need several messages from one conversation.

| Mode | Any support /92 | Complete /92 | Search p50 ms | Search p95 ms | Median snippet tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Literal | 16 | 13 | 0.8 | 1.3 | 0 |
| Episodes, one | 55 | 41 | 3.0 | 5.1 | 474 |
| Episodes, two | 55 | 43 | 3.4 | 5.5 | 461 |
| Episodes, five | 62 | 51 | 3.4 | 5.8 | 466 |

Literal search expects keywords.
It returned nothing for 93 of the 120 full questions, so its zero median has no value as a cost win.
Selecting the five-passage replay only for those empty results would raise complete support from 13 to 47.
This is a simulated retry policy, with neither live agent decisions nor tool overhead measured.
The product suggests a retry and keeps the original keyword results intact.

Starting directly with up to five passages per episode gained 11 complete sets and lost one relative to one passage per episode.
It gained four and lost 13 relative to the older passage search below.
Those releases differ, so this does not isolate a model effect.
The median 466 snippet tokens is 4.4 times the numeric target of 106.
The local timings exclude transport, reasoning, citation readback and formatting.
Complete evidence is a retrieval measure and cannot establish answer accuracy or refusal.
The command uses the same pinned inputs as below, leaves vectors empty and fails if either inference hook runs.

```sh
node experiments/memory-bench/probe-bench.mjs "$corpus" "$log" --text > /tmp/probe-text.jsonl
node --input-type=module -e 'import {textSummary} from "./experiments/memory-bench/probe-bench.mjs"; console.table(textSummary())'
```

The second command summarizes the checked-in replay.
To check a fresh run, pass its parsed JSON lines to `textSummary`.

## Local retrieval replay

These stored results use v0.111.1.
For the updated brief ranking and a command to check fresh runs, see [named speakers](../passages/named.md).

Passage search found the most complete supporting sets but used nearly six times the target median context.
The local latency measurements fall below both numeric thresholds for three modes.
Hardware, hosting, extraction, warmup and transport vary across systems.
The replay does not establish a competitive win, time ingestion, generate answers or measure refusal.
A [separate ingestion run](../runtime/turn-ingest.md) includes committed writes and per-turn semantic indexing.

| First page up to 10 | Any support /92 | Complete /92 | Complete within 22.15 ms /92 | Search p50 ms | Search p95 ms | Median tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Passages | 72 | 60 | 60 | 10.0 | 11.8 | 617 |
| Brief passages | 67 | 56 | 56 | 9.8 | 11.7 | 506 |
| Blend | 54 | 41 | 40 | 12.4 | 16.3 | 474 |
| Deep blend | 55 | 41 | 0 | 91.1 | 99.2 | 467 |

Count exact annotated turn IDs after checking citation text, speaker and episode against the source.
Two answerable questions lack annotations and receive no credit.
One annotation lists two IDs separated by a semicolon, so both are required.
Adversarial questions contribute to cost only.
The sample is one previously studied history and cannot establish transfer.

A separate stress test puts a hard 106-token cap on every response.
Even an ideal ranking could fit all annotated turns for only 77 of the 92 questions under that rule.
Taking whole turns in order until the next one exceeds that cap retains complete support for 42 questions with passages, 35 with brief, 35 with blend and 36 with deep blend.
The actual target is a median, so a useful next test is to spend less on unambiguous questions and retain more evidence when several turns are needed.

## Reproduce

The replay uses the logged questions in order and includes the session timestamp and speaker in each nonempty text turn.
The database contains only public fixture turns, with exact vector search.
Run one unrelated warmup query per mode, rotate the mode order on each question and time each search separately with fresh query inference, no ranking cache and resident q8 models.
Estimate context tokens as the nearest even integer on ties when dividing the Unicode character count of newline-joined snippets by four.
This excludes citation metadata and instructions.
The scorer takes the two middle token counts and truncates their mean, and takes sorted latency positions 60 and 113 counting from zero.

Run `node experiments/memory-bench/probe-bench.mjs` to score stored positions offline.
For a fresh replay use the [local PostgreSQL setup](../README.md#how-to-run-it) and run from the project root.
The runner checks both file hashes and recomputes the six published rows, questions and turn lengths before opening a disposable database.

```sh
dir=$(mktemp -d)
curl -fsSL https://raw.githubusercontent.com/snap-research/locomo/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376/data/locomo10.json -o "$dir/locomo10.json"
curl -fsSL https://raw.githubusercontent.com/hamza-dev-tech/agent-memory-bench/9be9d650a3ff853944bfc5b9e35ecd7b41e39e91/results/run-2026-09-23/probes.jsonl -o "$dir/probes.jsonl"
EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3 node experiments/memory-bench/probe-bench.mjs "$dir/locomo10.json" "$dir/probes.jsonl" > "$dir/replay.jsonl"
node --input-type=module -e 'import {probeSummary} from "./experiments/memory-bench/probe-bench.mjs"; import {readFileSync} from "node:fs"; console.table(probeSummary(readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse)))' "$dir/replay.jsonl"
```
