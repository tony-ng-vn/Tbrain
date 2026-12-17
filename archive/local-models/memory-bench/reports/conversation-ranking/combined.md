# Choosing the first conversation

The extra context is optional.
Use `--mode blend --contextual` for one view or add `--rerank` for two.
Both keep the cited message, the available conversations and all ranks below ten fixed.

## Accuracy

The comparison uses 1,978 LoCoMo questions with usable session labels.
The combined reader put a supporting session first on 1,571 questions, up from 1,564 with contextual search in v0.109.0.
It gained 28 first hits and lost 21.
Percentages use the same questions for both readers.
Intervals show changes in percentage points from 4,000 paired resamples of whole histories.

| Metric | One view | Combined | Paired 95% interval | Half-error target |
| --- | ---: | ---: | ---: | ---: |
| Hit at one | 79.07 | 79.42 | -0.26 to 0.88 | 87.60 |
| Recall at three | 86.63 | 86.84 | -0.15 to 0.61 | 92.30 |
| Recall at five | 90.23 | 90.71 | 0.10 to 0.80 | 94.70 |
| Reciprocal rank | 86.01 | 86.31 | -0.12 to 0.63 | 91.75 |
| nDCG at five | 85.05 | 85.48 | 0.15 to 0.68 | 91.45 |

The targets halve remaining error against the [published retrieval results](https://arxiv.org/html/2606.04194v1#S7).
None is met.
With only ten histories and several weights screened, these intervals are descriptive.
On the first six histories the reader gained 14 first hits and lost 12.
On the remaining four it gained 14 and lost nine, but recall at five fell from 90.88% to 90.80%.

On the same 470 LongMemEval-S questions, exact supporting messages at rank one rose from 328 to 331 with both indexes.
With all user messages indexed, supporting sessions at rank one rose from 440 to 442 and complete session coverage at five rose from 443 to 445.
With openings indexed, the first-hit count stayed at 439 and complete coverage at five rose from 442 to 443.
On that index, the count of questions where one result covered every required session fell from 155 to 154.

The live database replays reused the same q8 document vectors as earlier runs and used exact vector search.
They verified the first one and five hits against longer pages and checked 19,780 LoCoMo and 115,803 LongMemEval-S citation reads across the compared retrieval paths.
Stored permutations change only the first ten ranks.

## Selecting the views

We chose weights on the first six LoCoMo histories, then checked the remaining four and both LongMemEval-S indexes.
These public histories appeared in earlier experiments.
The first view uses the citation and at most one message per side.
We tried adding the citation alone, adding two preceding or two following messages with the citation, and using up to two messages on both sides.
We screened weights of 0, 0.2, 0.4, 0.6, 0.7, 0.8 and 1 for the original view and the same nonzero weights for each additional view.
We selected the highest sum of the five development metrics.
The original view received weight 0.4 and the wider two-sided view received 0.7.
The wider view on its own with weight 0.7 lost ten correct first results on those six histories.
When both input lists are identical, the reader keeps the original single pass at weight 0.7.
Each view uses the same [length-based batches](balanced.md) and a separate standardization across the same candidates.

## First-result shortcut

For a single result at offset zero, the reader can skip model work without changing the winner.
A vector of n standardized scores has Euclidean length sqrt(n), or zero for a constant vector.
The difference between two entries is its dot product with a vector containing one +1 and one -1.
Its magnitude is therefore at most sqrt(2n).
The reader multiplies this bound by the sum of the remaining weights.
It skips inference only if the leading margin beats the bound plus a small numerical guard.
With two distinct views it checks again after the wider view.
It never saves a partially ranked list for later pages.

## Time for one result

With one view the shortcut avoided scoring on 74 of 216 searches.
It was faster on 156 pairs and at least twice as fast on 74.
The overall median improved by 6.3%.
Combining views gave three more correct first hits with a 100 ms deadline but 23 fewer with a 50 ms deadline.

| Reader | Median ms | p95 ms | p99 ms | Zero passes | One pass | Two passes | Correct by 50 ms | Correct by 100 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| v0.109.0 | 26.62 | 33.37 | 37.69 | 0 | 216 | 0 | 173 | 173 |
| One view with shortcut | 24.95 | 32.90 | 36.35 | 74 | 142 | 0 | 173 | 173 |
| Combined with shortcut | 37.32 | 57.31 | 61.88 | 32 | 110 | 74 | 150 | 176 |

We sampled every ninth eligible LoCoMo question and removed four warmups, leaving 216 measurements per reader.
The readers rotated through the three positions on an Apple M4 Pro with PostgreSQL 17, q8 models and three extra workers.
Each requested one result with a precomputed query vector and no result or model-score cache.
All readers used the same scoring function with the same loaded model.
Times cover database access and scoring, excluding query embedding, model startup, transport and follow-up reads.
Every timed winner matched the corresponding full replay, including warmups.
We also reproduced every saved v0.109.0 ranking over 1,978 questions with the shortcut enabled and checked that each single hit agreed with the first hit on a longer page.
These are local Tbrain measurements.
The subset that can skip work depends on the query and corpus.

## A separate test at ten results

Neither change can move new conversations into the first ten.
We also tried increasing the semantic weight below rank five while keeping the first five fixed.
On the first six histories a weight of 3 instead of 0.8 gave the most hits at ten among twelve weights from 0 to 10.
It gained nine and lost four.
On the last four histories it gained one and lost eight.
We rejected that change.
See the [Hebb Mind comparison](../sources.md#hebb-mind-session-retrieval) for the remaining gap.

## Reproduction

Run the stored comparisons and regression tests from the repository root.

```sh
node experiments/memory-bench/compare-contextual.mjs --combined
node experiments/memory-bench/compare-hebb.mjs
node --test tests/memory-bench.test.mjs
```

Use the [disposable test database](../README.md#how-to-run-it), [pinned LoCoMo input](blend.md#reproduction) and the LongMemEval-S input.
Set `previous` to a separate checkout of `1b1a0de` with dependencies installed.
Run the timing pass alone.

```sh
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
bench=experiments/memory-bench
node "$bench/locomo.mjs" "$dir/locomo10.json" --combined > "$dir/locomo.jsonl"
node "$bench/episodes.mjs" "$dir/s.json" --combined --all-users > "$dir/expanded.jsonl"
node "$bench/episodes.mjs" "$dir/s.json" --combined > "$dir/opening.jsonl"
node "$bench/locomo.mjs" "$dir/locomo10.json" --time-leader "$previous" > "$dir/timed.jsonl"
node "$bench/compare-contextual.mjs" --combined "$dir/locomo.jsonl" "$dir/expanded.jsonl" "$dir/opening.jsonl" "$dir/timed.jsonl"
```
