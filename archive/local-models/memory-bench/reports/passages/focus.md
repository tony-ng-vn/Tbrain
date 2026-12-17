# Choosing supporting messages under a fixed budget

With two neighbors and one primary citation, [focused blend search](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/docs/tbrain.md#choosing-a-few-relevant-neighbors) returned a supporting message first on 1,362 of 1,986 LoCoMo questions.
Using the two nearest messages around the same citation did so on 1,195.
The selection gained 191 first hits and lost 24.
Returning every eligible neighbor up to twelve on each side still gave the best coverage.

## LoCoMo

Each row compares the same five ranked sessions, with one primary citation per session.
The budget is the maximum number of additional messages per result across both sides.
The nearest control takes exactly the same number, breaking equal distances in favor of the earlier turn.
It fills unused space at a session boundary from the other side, unlike a symmetric window.
The full reference includes every turn in the [verified window](windows.md).

| Neighbors | Mean messages at five | First hit | Any hit at five | Complete at five | Mean recall at five |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nearest 2 | 15.00 | 1,195 | 1,393 | 1,175 | 64.39% |
| Focus 2 | 15.00 | 1,362 | 1,598 | 1,393 | 75.04% |
| Nearest 4 | 25.00 | 1,400 | 1,648 | 1,454 | 77.90% |
| Focus 4 | 25.00 | 1,460 | 1,732 | 1,532 | 81.98% |
| Nearest 12 | 64.95 | 1,530 | 1,817 | 1,634 | 86.84% |
| Focus 12 | 64.95 | 1,539 | 1,836 | 1,655 | 87.89% |
| Full | 87.72 | 1,543 | 1,843 | 1,665 | 88.36% |

Counts require at least one annotated turn for any hit and all annotated turns for complete coverage.
All thirteen questions with unresolved or missing labels receive zero credit.
The live runs checked the ID, original text, speaker and source position of every selected neighbor.
They also checked that increasing the budget retains all previously selected messages.

On the first six histories two focused neighbors gained 112 first hits and lost 16 against the nearest control.
On the remaining four histories they gained 79 and lost eight, moving from 486 to 557 of 829.
Those histories were excluded from selection for this experiment but have appeared in earlier work.
We have only ten independent histories.

## External comparison and limits

The [D-ACR full evaluation](https://arxiv.org/html/2612.01976v1#A6) reports mean coverage of 24, 51 and 70 turns at one, three and five results.
Focus 12 returned 12.99, 38.96 and 64.95 respectively.
The [comparison targets](windows.md#comparison-with-published-numbers) halve the published error.
The first-hit score of 77.49% fell one question short of the 77.50% target.
This is a comparison with published numbers using different retrieval units and label handling.
We have no matched external rerun.

| Results | Focus 12 hit | Recall | Precision | Precision target | Distinct evidence ceiling |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 77.49% | 71.79% | 77.49% | 77.50% | 99.35% |
| 3 | 89.48% | 84.69% | 32.48% | 65.00% | 43.15% |
| 5 | 92.45% | 87.89% | 20.80% | 60.00% | 27.30% |

Even allowing multiple disjoint spans per session, 1,554 questions have only one labeled message.
If each relevant result must contribute a distinct labeled message, the number of relevant results cannot exceed the number of distinct labels.
For each question the bound divides the smaller of this count and the requested result count by the requested result count.
The table averages those fractions over all 1,986 questions.
Returning the same evidence in overlapping spans would violate the distinctness assumption.
The published precision targets remain in the ledger.

## Transfer to LongMemEval-S

We used the same 470 cleaned questions and all-user index as [the contextual comparison](../conversation-ranking/balanced.md).
The four-neighbor setting gained 28 complete cases at five and lost 14 against the nearest control.
It returned every supporting message ID for 338 questions versus 324, with a mean 24.72 messages in both arms.
The full context reached 448 with 57.92 messages.
On the 233 reserved questions complete coverage at five rose from 161 to 163, while complete coverage at one fell from 61 to 60.

These counts track message IDs.
Among supporting messages reached at five, 17 focused excerpts were truncated versus 11 for nearest and 24 for full context.
The excerpt can omit the answer even when its ID is correct.
Use the evidence read instruction to inspect the full text.

## Selection and cost

We screened 384 combinations of weights on the first six LoCoMo histories using first hits, any hits at five and recall at five across budgets of 2, 4, 12 and 16.
We kept a simpler rule without a separate term-overlap bonus for adjacent messages or a blanket preference for later messages.
Starting from negative log distance, the reader adds one for a named speaker and half a point for each distinct matching word after stopword removal and stemming, excluding the speaker name.
It adds half a point each for first-person wording and following a question, and subtracts half for asking a question.
These are English-oriented cues that can miss relevant details.
They never determine authorship or modify the source.
The closest passage wins a tie, then the earlier one.
Only the existing visible excerpts enter selection.

The timing pass rotated four plain blend arms across every ninth LoCoMo question on an Apple M4 Pro with local PostgreSQL 17.
We excluded four warmups and used nearest-rank percentiles over 217 samples.
Each call returned five results in one statement with the same primary IDs.
Elapsed time includes fetching and selecting neighbors but excludes query embedding, contextual scoring, JSON serialization and transport.
JSON byte counts describe response size, not token cost.

| Mode | Median ms | p95 ms | Mean bytes | Mean messages |
| --- | ---: | ---: | ---: | ---: |
| Context 1 | 8.22 | 11.50 | 9,593 | 14.42 |
| Focus 2 | 9.84 | 13.09 | 10,563 | 15.00 |
| Focus 4 | 9.75 | 12.77 | 16,205 | 25.00 |
| Context 12 | 9.36 | 12.83 | 48,285 | 88.17 |

Focus 2 reduced the response size by 4.57x against full context with a 0.48 ms higher median.
It still reads the wider window inside the local process.
A smaller response does not establish faster end-to-end search.

## Reproduction

Run the stored comparisons from the repository root.

```sh
node experiments/memory-bench/compare-focus.mjs
node --test tests/memory-bench.test.mjs
```

Use the [disposable database and LongMemEval input](../README.md#how-to-run-it) and [pinned LoCoMo file](../conversation-ranking/blend.md#reproduction).
The live replays used exact vector search and reused the same q8 document embeddings.
Run timing separately from the accuracy replays.
Saved rows contain identifiers, positions, truncation flags and measurements without source text.

```sh
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
bench=experiments/memory-bench
node "$bench/locomo.mjs" "$dir/locomo10.json" --focus > "$dir/focus.jsonl"
node "$bench/episodes.mjs" "$dir/s.json" --all-users --focus > "$dir/transfer.jsonl"
node "$bench/locomo.mjs" "$dir/locomo10.json" --time-focus > "$dir/timed.jsonl"
node "$bench/compare-focus.mjs" "$dir/focus.jsonl" "$dir/transfer.jsonl" "$dir/timed.jsonl"
```
