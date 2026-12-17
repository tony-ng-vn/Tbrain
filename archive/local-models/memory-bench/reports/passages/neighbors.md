# Keeping paraphrases in multi-message results

A keyword hit used to hide a different passage found by vector similarity in the same episode.
On cleaned LongMemEval-S with five messages allowed per episode, keeping both improved complete supporting-message coverage at 50 from 420 to 434 of 470 questions.
Each comparison below uses the same per-episode limit before and after the change.

| Cap | Questions | All at 5 | All at 10 | All at 50 | Gains / losses at 50 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 3 | All 470 | 326 to 326 | 371 to 374 | 393 to 410 | 19 / 2 |
| 3 | Development 237 | 167 to 167 | 191 to 191 | 202 to 206 | 6 / 2 |
| 3 | Reserved 233 | 159 to 159 | 180 to 183 | 191 to 204 | 13 / 0 |
| 5 | All 470 | 326 to 326 | 377 to 382 | 420 to 434 | 16 / 2 |
| 5 | Development 237 | 167 to 167 | 194 to 196 | 212 to 217 | 6 / 1 |
| 5 | Reserved 233 | 159 to 159 | 183 to 186 | 208 to 217 | 10 / 1 |

The first five messages were identical to the corresponding control for every question.
The new runs checked 22,495 and 22,879 citation readbacks, respectively.
With a cap of five, 36 questions still lacked at least one required message at 50.
[Attemory reports](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md) 99.15% at 50 with Qwen3.5 9B.
Our conservative target of 469 hits halves the error implied by that rounded percentage.
We did not run the competing system.

## Why delay extra semantic hits?

Giving a paraphrase as much priority as a strong second keyword match displaced useful results in development simulations.
The reader keeps each episode's original first citation and adds a delay of four rank positions to extra vector matches.
It uses only the same filtered neighbors from the selected semantic episodes, removes duplicate passages before enforcing the cap and paginates the resulting order.
One citation per episode remains the default.
The delay does not guarantee identical results on short lists or other corpora.

The [partial q8 fixture](../conversation-ranking/hybrid.md) supplies a vector only for the opening user message in each session.
These exact scans test competition between that passage and keyword hits.
A separate database test covers multiple embedded messages in an episode.
The [previous comparison](multiple.md) defines the split and the requirement to retrieve every labeled user and assistant turn.
The reserved split was used for earlier work.
This measures evidence retrieval, leaving answer quality, abstentions and performance on fully embedded archives open.

In a separate local smoke test, we added five pairs of keyword and paraphrase passages to ten million synthetic passages in a rolled-back transaction.
We used HNSW with search breadth 200, a user role filter and a cap of three.
All five paraphrases appeared alongside the keyword matches and passed source readback.
One-item pages reproduced the longer results, including other hits between a keyword match and its paraphrase.
Five constructed examples cannot establish production recall or latency.

## Reproduce

Use the first command offline.
For the remaining commands follow the [data and database setup](../README.md#how-to-run-it).
The controls are v0.74.0 with caps three and five.
To reproduce the control with five at that revision, change both `per_episode:3` arguments to `per_episode:5` and run with `--multiple`.

```sh
node experiments/memory-bench/compare-neighbors.mjs
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --multiple > "$dir/three.jsonl"
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --five > "$dir/five.jsonl"
node experiments/memory-bench/compare-neighbors.mjs "$dir/three.jsonl" "$dir/five.jsonl"
```
