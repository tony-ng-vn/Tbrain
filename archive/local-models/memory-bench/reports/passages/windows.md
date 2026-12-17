# Supporting messages around a citation

On 1,986 LoCoMo questions the top contextual blend citation contained an annotated message 849 times.
Returning up to two messages on each side raised that count to 1,393.
At twelve on each side it reached 1,543.
The ranking and primary citations stayed fixed.
[Local blend search](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/docs/tbrain.md#returning-the-messages-around-a-citation) can return these neighbors with separate evidence IDs in one database call.

## Full LoCoMo replay

Each first result covers one distinct session.
A hit requires at least one annotated message in the returned text.
Recall measures the fraction of annotated messages covered per question.
Precision counts results containing at least one annotated message and divides by the requested result count.
The scores below are averages in percent.
Turns count individual messages, including citations.

| Neighbors per side | First hits | Hit at one | Recall at one | Mean turns in first result |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 849 | 42.75 | 38.34 | 1.00 |
| 1 | 1,175 | 59.16 | 53.44 | 2.88 |
| 2 | 1,393 | 70.14 | 64.69 | 4.69 |
| 3 | 1,429 | 71.95 | 66.58 | 6.42 |
| 6 | 1,521 | 76.59 | 71.08 | 11.01 |
| 12 | 1,543 | 77.69 | 72.01 | 17.56 |

Two neighbors recover 544 of the 694 additional first hits available at twelve.
The largest window gained 416 on the first six histories and 278 on the last four.
We explored window sizes on the first six before replaying all ten.
The last four have appeared in earlier experiments.
Their hit rate rose from 42.58% to 76.12% on 829 questions, below the 77.50% first-hit target.
Only ten independent histories are available.

## Comparison with published numbers

[Table 11 of D-ACR](https://arxiv.org/html/2612.01976v1#A6) reports full-set retrieval with variable segments.
We used the [recorded scores](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/experiments/memory-bench/data/dacr.jsonl) to calculate targets halfway from the best reported percentage to 100.
Each cell in the last three columns gives hit, recall and precision in that order.

| Results | Mean Tbrain turns | Mean D-ACR turns | Tbrain at twelve | D-ACR | Targets |
| ---: | ---: | ---: | --- | --- | --- |
| 1 | 17.56 | 24 | 77.69 / 72.01 / 77.69 | 55 / 50 / 55 | 77.5 / 75 / 77.5 |
| 3 | 52.96 | 51 | 89.78 / 85.05 / 32.58 | 82 / 75 / 30 | 91 / 87.5 / 65 |
| 5 | 87.72 | 70 | 92.80 / 88.36 / 20.89 | 89 / 83 / 20 | 94.5 / 91.5 / 60 |

Hit and precision at one are the same event.
The full-set estimate clears that target by 0.19 percentage points.
This is a comparison with rounded published numbers.
We did not rerun D-ACR, match the returned turn budgets, verify identical handling of irregular labels or evaluate generated answers.
The five-result Tbrain run returned more turns.
These numbers cannot establish a twofold advantage.

For a fixed ranking, even reading every message in each returned session would cap hit rates at 78.55%, 90.89% and 94.06% respectively.
The last two targets require better session selection.
Even perfect session selection cannot beat 40.67% precision at three or 25.20% at five when each result must refer to a different session.
These bounds average the smaller of the result count and the number of distinct supporting sessions, divided by the result count.
The next comparison needs to evaluate separate evidence spans within a session while accounting for overlapping text and repeated citations.

## What was checked

The [pinned LoCoMo release](../conversation-ranking/blend.md#study-design) contains 1,986 questions.
Four have no evidence and nine have at least one reference that fails an exact match to a dialogue ID after trimming whitespace.
Those thirteen receive zero on all quality measures, including when some labels resolve.
We did not repair malformed labels or guess the intended messages.
On the remaining 1,973 questions the largest window scored 78.21% hit at one and 72.48% recall at one.

We ran [contextual blend](../conversation-ranking/balanced.md) with exact vector search on local PostgreSQL 17 and reused the pinned q8 document embeddings.
The live reader returned five results with up to twelve messages on each side.
All 174,210 returned messages, counting repeated appearances, matched the seeded source text, position, episode and evidence read ID.
No text was truncated in this fixture.
The smaller windows are computed by clipping those verified spans.
All 1,978 questions in the earlier session benchmark retained their five session ranks.
The stored rows contain only history and question indices, resolved labels and the session number, zero-based citation position and session length for each hit.
Real messages can exceed 512 characters, be deleted or have redacted neighbors.
In those cases a window can contain less evidence than this fixture suggests.

## Cost of returning context

We sampled every ninth question and rotated the order of four plain blend searches with five results each.
We excluded four warmups and report nearest-rank latency percentiles and mean JSON response sizes for the remaining 217 queries.
All arms used the same precomputed query vector and returned identical primary IDs.
Separate reads used the existing evidence reader once per hit.
The two-message inline results matched the neighbor IDs and text from those reads.
Their metadata shapes differ.

| Messages per side | Database calls | Median ms | p95 ms | Mean bytes | Mean turns |
| --- | ---: | ---: | ---: | ---: | ---: |
| None | 1 | 7.58 | 10.86 | 4,489 | 5.00 |
| Two inline | 1 | 8.26 | 11.49 | 14,406 | 23.38 |
| Twelve inline | 1 | 9.21 | 12.52 | 48,285 | 88.17 |
| Two via separate reads | 6 | 9.48 | 12.98 | 18,593 | 23.38 |

Timing covers the local database and response assembly on an Apple M4 Pro.
It excludes query embedding, contextual scoring, JSON serialization and transport.
The timing run isolates expansion costs and uses a different ranking from the accuracy run.

## Separate scale check

We checked the first five plain blend results with and without twelve neighbors per side on the [ten-million-passage synthetic fixture](../runtime/scale.md).
The three queries were `track3 case3`, `track20 topic20` and `track37 ceramic`.
All fifteen anchors stayed fixed and all 315 neighbor IDs and texts matched a separate query ordered by episode offset and ID.
The fixture casts MD5 hashes to UUIDs, so some IDs fail the stricter evidence reader validation.
This check used direct read-only SQL and does not establish API readback on that fixture.

## Reproduction

Score the saved evidence and validate the limits offline.

```sh
node experiments/memory-bench/compare-windows.mjs
node --test tests/memory-bench.test.mjs
```

For a live replay, use the [disposable database](../README.md#how-to-run-it) and [pinned file](../conversation-ranking/blend.md#reproduction).
Run the timing pass alone.

```sh
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
bench=experiments/memory-bench
node "$bench/locomo.mjs" "$dir/locomo10.json" --windows > "$dir/windows.jsonl"
node "$bench/locomo.mjs" "$dir/locomo10.json" --time-windows > "$dir/timing.jsonl"
node "$bench/compare-windows.mjs" "$dir/windows.jsonl" "$dir/timing.jsonl"
```
