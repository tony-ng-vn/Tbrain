# Starting longer scoring batches first

With two extra workers, a full reranking request ran three batches together and waited for the slowest before starting the fourth.
The main session can finish the shorter two back to back while the two workers score longer batches.
With three extra workers, the ten-passage contextual scorer can start the heaviest batch first to overlap its inference with tokenizing the others.

We estimate padded work by multiplying the number of passages by the character length of the question plus the longest passage in the batch.
Character count is an approximation of tokenizer output.
Changing group membership can affect quantized scores, so the scheduler reorders whole batches and assigns each result to its original position.
It checks the returned count for each batch, since too few scores in one and too many in another could otherwise shift citations.
A busy worker retains the [local fallback](parallel-scoring.md).
The scheduler creates no additional model sessions.
Serial scoring remains the default.

A pilot that let one extra worker run its next batch immediately slowed scoring on that configuration.
With one worker we kept the existing order and wait between pairs of batches.

## Two paired runs

We replayed the [120 public questions](../public-benchmarks/probes.md) with an Apple M4 Pro, PostgreSQL 17, exact vector search, resident q8 models and six embedding threads.
The timer includes fresh query inference, database work, tokenization, scoring and result assembly.
It excludes process and model startup, transport, evidence readback and answer generation.
Each row compares the scorer from `73fa447` to the new one.
The two columns in each cell are the two runs in milliseconds.
The second run reversed which scorer ran first on every question.

| Mode | Extra workers | Median before | Median after | p95 before | p95 after | Faster pairs out of 120 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Wide brief | 2 | 32.69 / 32.78 | 30.50 / 30.11 | 47.67 / 48.29 | 42.95 / 43.05 | 116 / 113 |
| Hybrid | 2 | 48.72 / 48.97 | 42.91 / 42.81 | 58.78 / 59.26 | 52.42 / 52.76 | 119 / 117 |
| Wide brief | 3 | 23.64 / 23.41 | 23.19 / 22.88 | 31.61 / 31.55 | 30.65 / 31.39 | 91 / 86 |

Wide brief used an initial limit of ten and could score a second group of ten.
Hybrid used twenty results with up to five per conversation.
The runner rotated the three configurations between questions, alternated the order of each pair and used no query, ranking or score cache.
Both arms shared the same weights, with one of the three extra workers left idle for the two-worker comparison.
The measurements cover sequential requests on one history, and the repeated questions are not independent samples.

All 720 pairs matched exactly on model scores and full search responses.
In a separate check across all ten timestamped LoCoMo histories, we replayed both ten-passage scoring calls for each of the 1,957 eligible questions.
With both two and three extra workers, every score in all 3,914 calls matched the earlier local q8 scores exactly.
That check included the second call even when a short first page could defer it.
The brief results also matched the [recorded citation IDs](../passages/single-pages.md).
They retained complete first-page evidence on 62 of 92 answerable questions.
Within 22.15 ms, the two-worker run went from six to seven complete results on the first pass and stayed at six on the second.
Three workers stayed at 34 and 35 respectively.
Even the fastest mode missed the 19.15 ms median and 22.15 ms p95 targets.
The comparisons do not establish a lead over another system or measure answer accuracy.

## Reproduce

Run `node experiments/memory-bench/compare-scoring-time.mjs` to verify the [stored timing rows](../../results/runtime/batch-times.jsonl).
Each row records the question index, which arm ran first, then the three pairs of times in table order.
The old scorer is arm zero.
Each pair always lists the old time first.
The report uses the mean of the two middle times for the median and sorted position 114 of 120 for p95.

For a fresh run, use the [public files and disposable database](../public-benchmarks/probes.md#reproduce).
Set `previous` to a checkout of `73fa447` with dependencies installed.

```sh
bench=experiments/memory-bench
export EMBEDDING_DTYPE=q8 EMBEDDING_THREADS=6
node "$bench/time-batches.mjs" "$dir/locomo10.json" "$dir/probes.jsonl" "$previous" > "$dir/forward.jsonl"
node "$bench/time-batches.mjs" "$dir/locomo10.json" "$dir/probes.jsonl" "$previous" --reverse > "$dir/reverse.jsonl"
cat "$dir/forward.jsonl" "$dir/reverse.jsonl" > "$dir/times.jsonl"
node "$bench/compare-scoring-time.mjs" "$dir/times.jsonl"
```
