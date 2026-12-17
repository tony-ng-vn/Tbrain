# Finding short replies in wide passage search

The [wide reader](wide-passages.md) can promote a useful reply only if it reaches one of the first twenty positions.
Rewarding vocabulary size throughout the search can leave a short answer behind longer, less specific messages.

For neutral questions, keep the first ten database matches and rank the rest by similarity plus 0.1 times weighted keyword coverage.
This removes the vocabulary bonus only if all keyword candidates have embeddings and no candidate has a user, Tony or assistant role.
The remaining scores can only decrease.
That keeps the initial scoring batch, leading pair and first-page size intact.
The reader applies the same database order on every page so a displaced message remains accessible.
The change affects only local wide passage search, including later positions when no name matches.

## Results across ten histories

The [new orders](../../results/passages/reply-orders.jsonl) use the same timestamped LoCoMo passages as the [previous wide reader](../../results/passages/wide-passages.jsonl).
Complete coverage requires every annotated turn for each of the 1,540 answerable questions.
Follow continuation offsets for fixed cutoffs.
The adaptive first page can contain fewer than ten results.

| Complete evidence | Previous | Current | Gained | Lost |
| --- | ---: | ---: | ---: | ---: |
| Two results | 783 | 783 | 0 | 0 |
| Five results | 958 | 975 | 24 | 7 |
| First page | 946 | 950 | 16 | 12 |
| Ten results | 1,040 | 1,068 | 41 | 13 |
| Twenty results | 1,085 | 1,126 | 70 | 29 |

At twenty, 36 of the 41 net gains came from single-hop questions.
Temporal questions lost three complete first pages on balance despite gaining four complete results at twenty.
Across all 1,986 questions, including adversarial questions, the median estimated context at twenty dropped from 1,188 to 980 tokens.
The first-page median stayed at 150.
These estimates use newline-joined citation text and exclude metadata.

We screened vocabulary and coverage weights on histories two through six.
Changing the first batch lost first hits on the last four histories.
We also examined the later candidates on those histories while choosing the rule.
The comparisons are exploratory.
At ten, complete coverage held at 104 of 152 on the first history, rose from 490 to 508 of 733 on the development histories and rose from 446 to 456 of 655 on the last four.
First-page coverage on the last four fell from 397 to 396.

## Public probe checks

On the [120 independent calls](../../results/passages/reply-probes.jsonl), complete first-page coverage stayed at 62 of 92 answerable questions.
Median estimated context stayed at 182 tokens against the [target](../public-benchmarks/probes.md) of 106.
The local replay took 22.9 ms at the median and 32.0 ms at p95.
It used resident q8 models, six embedding threads and three extra ranking workers.
These are single-run observations and do not establish a latency improvement.

We also checked a separate [per-turn import](../runtime/turn-ingest.md) with one episode per message.
Switching the ordinary passage reader from indexed to exact vector search left all 120 orders unchanged on that fixture.
Recomputing embeddings in length-sorted batches of eight reproduced the earlier session fixture's ordinary passage orders, including two more questions with some supporting evidence.
Quantized batching can matter even on identical text.

In a separate paired check on the individually embedded turns, the old and new wide readers both covered 59 questions completely on the first page.
At ten, complete coverage fell from 62 to 61.
At twenty it rose from 64 to 69.
Those turns lack same-episode companions.
The comparison does not measure answer generation or adversarial refusal.

## Reproduction

Use commit `e780792` for the recorded reader.
Use the [probe setup](../public-benchmarks/probes.md#reproduce) with the pinned public files and a disposable loopback database.
The ten-history replay uses exact vector search, verifies repeated first pages and joins continuations through twenty.
The stored run reused precomputed document vectors during setup.
Within each row the original ten candidates keep their indices.
The ten additional candidates are numbered in their final order of appearance.
Each reader's coverage and token counts use its own candidate set.

```sh
bench=experiments/memory-bench
export EMBEDDING_DTYPE=q8 EMBEDDING_THREADS=6 TBRAIN_RERANK_WORKERS=3
node "$bench/probe-bench.mjs" "$dir/locomo10.json" "$dir/probes.jsonl" --wide > "$dir/reply-probes.jsonl"
node "$bench/named.mjs" "$dir/locomo10.json" --resume > "$dir/reply-orders.jsonl"
node "$bench/compare-wide-passages.mjs" --replies "$dir/reply-orders.jsonl" "$dir/reply-probes.jsonl"
```

Run `node experiments/memory-bench/compare-wide-passages.mjs --replies` to check the stored orders and probe calls offline.
