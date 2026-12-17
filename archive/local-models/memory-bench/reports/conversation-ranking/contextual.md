# Ranking a citation in context

The optional contextual reader in v0.106.0 put a relevant conversation first on 1,564 of 1,978 LoCoMo questions.
Plain blend did so on 1,510.
The change gained 85 first hits and lost 31.
For a short deadline plain blend was faster.
On LongMemEval-S the existing reranker still found more complete sets of conversations at five.

## LoCoMo

Scores are percentages.
The intervals show changes in percentage points over plain blend, from 4,000 paired bootstrap samples of entire histories.
The published column uses [Table 4, e5-large-v2 with BM25](https://arxiv.org/html/2606.04194v1#S7).
We did not rerun that system or reproduce its tuning protocol.

| Metric | Plain | Contextual | Paired 95% interval | Published | Half-error target |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hit at one | 76.34 | 79.07 | 1.68 to 3.95 | 75.20 | 87.60 |
| Recall at three | 85.60 | 86.56 | 0.26 to 1.75 | 84.60 | 92.30 |
| Recall at five | 89.80 | 90.30 | 0.00 to 0.97 | 89.40 | 94.70 |
| Reciprocal rank | 84.21 | 86.00 | 1.12 to 2.49 | 83.50 | 91.75 |
| nDCG at five | 83.60 | 85.09 | 0.98 to 2.01 | 82.90 | 91.45 |

The first six histories gained 43 first hits and lost 17 on 1,154 questions.
The last four gained 42 and lost 14 on 824 questions, raising the hit rate from 74.39% to 77.79%.
All five measures rose on each split.
The overall recall-at-five interval reaches zero and none of the five point estimates meets its target.
The corpus has only ten independent histories.

## Transfer to LongMemEval-S

Each row gives counts over the same 470 cleaned questions with one citation per conversation.
First hit requires any supporting conversation at position one.
Complete at five or ten requires all supporting conversations.
First message requires an exact supporting message at position one.

| Index | Reader | First hit | Complete at five | Complete at ten | First message |
| --- | --- | ---: | ---: | ---: | ---: |
| User openings | Plain blend | 430 | 436 | 453 | 318 |
| User openings | Blend with rerank | 430 | 448 | 462 | 318 |
| User openings | Contextual | 439 | 443 | 453 | 327 |
| All user messages | Plain blend | 439 | 437 | 458 | 321 |
| All user messages | Blend with rerank | 439 | 450 | 467 | 321 |
| All user messages | Contextual | 440 | 443 | 458 | 327 |

On the expanded index, contextual scoring gained eight complete cases at five and lost two against plain blend.
Against the existing reranker it gained three and lost ten.
That reranker can promote additional conversations from deeper ranks.
Prefer it for coverage across several conversations on this workload.
The three readers share the same candidate sets and citation choices.
The runs checked 19,780 LoCoMo and 115,803 LongMemEval citation reads.

## Accuracy within a time budget

We sampled every ninth eligible LoCoMo question, alternated which mode ran first and excluded four warmup pairs.
The 216 measured pairs used ten results, precomputed query vectors, three extra scoring workers and no result cache.
Each timed order matched the corresponding accuracy run.
Elapsed times include database access and local scoring but exclude query embedding, transport and evidence readback.
A timed hit requires a relevant conversation at rank one before the deadline.

| Mode | Median ms | p95 ms | p99 ms | Hits within 50 ms | Hits within 100 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plain | 8.31 | 12.41 | 15.25 | 169 | 169 |
| Contextual | 46.48 | 53.57 | 56.62 | 138 | 173 |

At 50 ms the extra scoring cost more hits than it recovered.
At 100 ms it gained four hits on balance.
The deadlines are illustrative and these measurements describe a warm local process.

## Ten million synthetic passages

We requested twenty results from the same local PostgreSQL fixture with a 64 MB work memory setting.
Both modes returned the same twenty citation IDs per query and retained positions eleven through twenty.
The first round alternated execution order and the second reversed it.
We excluded the first two pairs in each family per round, leaving 28 pairs per family.
Each query used a track term plus a case, topic or ceramic term.
The timing boundary matches the LoCoMo timing run.

| Family | Plain median / p95 ms | Contextual median / p95 ms |
| --- | ---: | ---: |
| Case | 14.65 / 72.40 | 30.09 / 83.86 |
| Topic | 39.36 / 231.28 | 54.30 / 328.31 |
| Ceramic | 240.26 / 275.21 | 253.82 / 290.51 |

The small sample and execution order make tail estimates noisy.
These synthetic measurements do not test retrieval accuracy.

## How scoring works

[Contextual blend](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/docs/tbrain.md#scoring-a-citation-in-context) starts with the [plain blend ranking](adjacent.md).
It scores only the first ten conversations and keeps the same citation for each.
The excerpt contains the citation and, where space permits, one visible neighbor on each side.
The scorer reserves space for the citation first and uses up to the last 240 characters of the preceding message.
The combined excerpt stops at 700 characters before tokenization.
Role and date filters disable neighboring text.
The model can use a nearby statement that is absent from the cited passage.
Read the conversation before drawing a conclusion from a high rank.

We add 0.7 times the standardized MiniLM logit to the existing blend score.
The mean and population standard deviation use just the scored prefix.
A standard deviation below 1e-9 leaves the ranking unchanged.
Unlike the previous reranker, this option can replace the first hit.
It cannot move a conversation into the first ten from outside that set.

We used the first six LoCoMo histories for selection.
Signals based on multiple semantic matches, speaker names and question marks offered little improvement.
We tried centering the excerpt on the nearest vector match and on the existing citation.
For each we screened 13 weights with raw scores and 13 with standardized scores.
We selected the latter with the citation as the center using the combined change in the five retrieval metrics.
The live reader limits preceding text to protect long citations.
The screen used the first 700 characters of the three messages in order.
The last four histories were excluded from this selection but have appeared in prior work.
All ten histories come from the same benchmark.

The replays used PostgreSQL 17 with exact vector search, the same q8 document embeddings as [the earlier comparison](blend.md#study-design), and MiniLM with three additional workers.
We checked that the first five citations match the prefix returned at twenty.
Each cited text was compared with its input and the evidence readback for the first five in both LoCoMo arms and every result in all three LongMemEval arms.
These checks cover retrieval, not answer generation.

## Reproduction

Run the following from the repository root to score the saved rankings and check the fixtures.

```sh
node experiments/memory-bench/compare-contextual.mjs
node --test tests/memory-bench.test.mjs
```

For these historical orders and timings, use a checkout of `1181b5f`.
See [the newer batching comparison](balanced.md) to replay the current reader.
Use the [disposable database and pinned LongMemEval input](../README.md#how-to-run-it) and [pinned LoCoMo file](blend.md#reproduction).
The live comparison checks the controls, labels, citation positions and ranking suffix against the stored results.

```sh
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/locomo.mjs "$dir/locomo10.json" --contextual > "$dir/locomo.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --contextual --all-users > "$dir/expanded.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --contextual > "$dir/opening.jsonl"
node experiments/memory-bench/compare-contextual.mjs "$dir/locomo.jsonl" "$dir/expanded.jsonl" "$dir/opening.jsonl"
```

Each stored order is a permutation of at most ten positions relative to the plain blend prefix.
In the transfer report the rerank column describes the control.
False selects plain blend and true selects the previous blend reranker.
The new reader is the same in both comparisons.

To repeat the timing run with the [synthetic fixture](../runtime/scale.md), use `node experiments/memory-bench/time-contextual.mjs "$socket_dir" "$port"` on its local PostgreSQL socket with the same model settings.
Use the same LoCoMo command with `--time-contextual` to repeat the paired timing sample.
