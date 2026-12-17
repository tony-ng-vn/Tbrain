# Supporting citations in brief search

A short reply can supply the detail missing from a higher-scoring turn.
For example, a speaker might describe adopting a puppy and give its name in another message.
When the first result comes from someone named in the question, the optional brief reranker now favors that speaker's other messages in the same episode.

## Rule

Keep the leading result and decide whether it has a clear lead using the [previous rule](brief-rerank.md).
If the lead is smaller than 1.5 points, also protect the second result.
For narrow questions, give other turns from that named speaker in the same episode one extra point when sorting the remaining candidates.
A tie keeps the previous order.
The speaker must match by the full normalized visible label.
Two different people with the same label cannot be distinguished by this rule.
Generic user and assistant roles do not qualify.

Start from the previous page size.
Keep two citations on a clear lead.
Otherwise allow a trailing citation to move to the next page if it falls more than five points behind the leader, keeping at least three when available.
For broad questions, skip the one-point preference and allow a ten-point difference.
Stop trimming on a turn from the same named speaker in the same episode.
Use the original scores for trimming.
A caller's smaller limit still applies.
The reader never reaches beyond the same ten candidates or changes any citation text.
Continue using the returned offset with the same options to check for corrections or missing evidence.

## Results

The [ten-history replay](../../results/passages/brief-support.jsonl) compares against the previous reranked brief reader at `b65152f`.
The denominator includes all 1,540 answerable questions.
All 1,986 queries count toward context cost, including 446 adversarial ones.
The first-hit measure credits any annotated turn at position one.
All other depths require every annotated turn and use continuation as needed for fixed cutoffs.

| Measure | Previous | Current | Gained | Lost |
| --- | ---: | ---: | ---: | ---: |
| First hit | 834 | 834 | 0 | 0 |
| Complete at two | 779 | 783 | 4 | 0 |
| Complete at five | 921 | 924 | 4 | 1 |
| Complete first page | 911 | 918 | 7 | 0 |
| Complete at ten | 987 | 987 | 0 | 0 |

The first page got shorter on 227 questions.
Mean estimated citation text fell from 283 to 266 tokens and the median fell from 152 to 151.
The count uses the newline-joined citation text and excludes metadata and continuation.
Some evidence was present on 1,134 first pages, up from 1,127.
All seven complete first-page gains came on single-hop questions.
One question lost complete evidence at a fixed cutoff of five, even though the adaptive first page had no losses.

| Histories | Answerable | Complete first page before / after | Mean tokens before / after |
| --- | ---: | ---: | ---: |
| First | 152 | 91 / 91 | 307 / 295 |
| Two through six | 733 | 435 / 440 | 280 / 264 |
| Last four | 655 | 385 / 387 | 282 / 262 |

The first history overlaps the public replay.
Histories two through six were used for development.
We inspected results on the remaining four and refined the rule after finding a regression.
These are exploratory results, and a new collection is needed to measure generalization.

A hard page cap discarded supporting turns, especially on broader questions.
An earlier version let several messages from one speaker crowd out the second result on a close question.
In the last history, the annotated answer to the question at zero-based index 82 moved from second to fourth on a three-result page.
This motivated protecting the second result when the leading scores are close.
The comparison checks this invariant independently of whether the second result was annotated.

## Public replay

The [120 logged questions](../public-benchmarks/probes.md) overlap the first history.
The [independent search calls](../../results/passages/brief-support-probes.jsonl) used PostgreSQL 17 with exact neighbor search, resident q8 models, six embedding threads, three extra ranking workers and fresh query inference on an M4 Pro.
All 120 first pages matched the corresponding positions and page lengths from the ten-history run.
Of 92 answerable questions, 68 retained some annotated evidence and 57 retained all of it.
Mean estimated citation text fell from 327 to 313 tokens.
Median context stayed at 182 against the target of 106.
Warm search time was 19.9 ms at the median and 22.5 ms at p95, above the 19.15 and 22.15 ms targets.
This timing excludes model startup and transport.
It cannot isolate the effect of this ranking change or establish a lead over another system.
We measured retrieval only, without generating answers or scoring refusals.

The [generic speaker check](brief-rerank.md#transfer-check) also replayed five ConvoMem personas.
All 1,964 saved shortlists kept the same order and first-page size without calling the scorer.
This checks fallback behavior independently of database retrieval.

## Reproduce

Run `node experiments/memory-bench/compare-support.mjs` to validate the recorded permutations, page lengths, probe overlap and coverage.
For live searches, follow the [probe setup](../public-benchmarks/probes.md#reproduce) for the pinned input files and a disposable loopback database.
Run the two replays separately.

```sh
export EMBEDDING_DTYPE=q8 EMBEDDING_THREADS=6 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/probe-bench.mjs "$dir/locomo10.json" "$dir/probes.jsonl" --rerank > "$dir/support-probes.jsonl"
node experiments/memory-bench/named.mjs "$dir/locomo10.json" --rerank > "$dir/support.jsonl"
node experiments/memory-bench/compare-support.mjs "$dir/support.jsonl" "$dir/support-probes.jsonl"
```
