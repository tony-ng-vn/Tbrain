# Can a local model move the supporting messages into the first five?

On cleaned LongMemEval-S, a second local model retrieved every labeled message within five hits on 365 of 470 questions, up from 326.
At least one supporting message appeared on 439 questions, compared with 421 before.
Complete coverage at ten changed from 382 to 402.
Coverage of all required conversations within the first five messages changed from 405 to 406.

| Questions | Count | Before | After | Gains | Losses |
| --- | ---: | ---: | ---: | ---: | ---: |
| overall | 470 | 326 | 365 | 43 | 4 |
| dev | 237 | 167 | 183 | 19 | 3 |
| reserved | 233 | 159 | 182 | 24 | 1 |
| single-session-user | 64 | 57 | 60 | 3 | 0 |
| multi-session | 121 | 64 | 76 | 13 | 1 |
| single-session-preference | 30 | 13 | 17 | 4 | 0 |
| temporal-reasoning | 127 | 87 | 95 | 10 | 2 |
| knowledge-update | 72 | 59 | 69 | 10 | 0 |
| single-session-assistant | 56 | 46 | 48 | 3 | 1 |

The gains are uneven.
For questions about a single assistant response, complete coverage at ten fell from 50 to 49.
On preference questions the first five messages covered all needed conversations in 24 cases, down from 25.

The [control](../passages/neighbors.md) and the new run use exact local hybrid search with up to five messages per episode and the same partial q8 vectors.
The database run checked 22,879 citation readbacks.
Each request kept the same first hit and candidate set through twenty, so coverage at fifty remained 434.
The reserved questions were used for previous experiments.
Neither answer generation nor the 30 abstention cases were scored.

## What still limits retrieval

Of the 144 original misses at five, 88 could be solved by reordering the first twenty.
Another 15 need at least one message from positions 21 through 50.
For 35 more, at least one required message is missing even at fifty.
The remaining six questions need more than five messages and stay in the denominator.
Even an ideal ordering of the first twenty reaches only 414.
The target of 427 halves the error in [Attemory's published 81.70% result](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LongMemEval.md).
We did not run the competing model locally.

## How it works

The opt-in local hybrid reader scores the first 20 filtered passages in fixed batches of five.
It keeps the first result and orders the rest by one quarter of the cross-encoder logit minus the natural logarithm of the original one-based rank.
The preferred speaker gets two additional points using the existing intent classifier.
There is no speaker bonus for neutral questions.
The [MiniLM cross-encoder](https://huggingface.co/Xenova/ms-marco-MiniLM-L-6-v2/tree/a09144355adeed5f58c8ed011d209bf8ee5a1fec) runs locally with quantized weights and two inference threads.
It scores question and passage pairs using at most 700 characters per passage and 192 tokens per pair.
The original citations and excerpts stay intact.

We explored model weights, speaker preference, time cues and candidate counts on the 237 development histories.
With a protected first hit the best observed development count at five was 181 for ten candidates, 183 for twenty and 185 for fifty.
Median model scoring in the development simulation took about 147 ms for twenty and 385 ms for fifty on this machine.
We chose twenty to limit the cost and left scoring off by default.
These exploratory timings exclude model loading, query embedding, retrieval, attribution and transport.
They are not end-to-end latency estimates.

In a separate replay on 41 development histories, we excluded the first call to warm the model.
Across the remaining 40, the median scoring step took 157 ms on new inputs and 0.06 ms for the immediate identical repeat.
The replay checked both rankings against the database run.
The score cache uses a digest of the exact question and ordered excerpts.
A cache hit still requires eligible source reads and current attribution.
A separate CLI and local MCP smoke test agreed across two pages of four synthetic passages.

## Reproduce

The first command scores the stored rankings offline.
For later runs see [deeper personal evidence](../passages/deeper.md).
To reproduce this historical run, use v0.76.0 and the [pinned data and disposable database setup](../README.md#how-to-run-it) for the next two.
The first run can download both models.
The harness requests five hits separately and checks them against the longer page.
The comparator rejects changes to the labels, first hit, candidate set or ordering after position twenty.

```sh
node experiments/memory-bench/compare-rerank.mjs
EMBEDDING_DTYPE=q8 node experiments/memory-bench/episodes.mjs "$dir/s.json" --rerank > "$dir/rerank.jsonl"
node experiments/memory-bench/compare-rerank.mjs "$dir/rerank.jsonl"
```
