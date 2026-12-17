# Updates across conversations in brief search

In v0.105.0 the optional [brief passage reader](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/docs/tbrain.md#a-shorter-first-page) returned 3,844 first-page citations across 1,964 ConvoMem questions, down from 5,634 in [v0.104.0](brief.md).
These pages contained 2,187 relevant messages, up from 2,176.
Pooled micro precision rose from 38.62% to 56.89%.
The first page included every required message on 1,900 questions, up from 1,889.
It included at least one relevant message on 1,916 questions, down from 1,925.
Improvements on questions with several supporting messages can coexist with more empty searches for relevant evidence.

For a decision that could have changed, read beyond the first page.
At the same depth of ten both versions covered 1,948 questions completely and returned identical sets of citations per question.
Neither version can recover a message outside those ten by reordering them.

## Where the difference comes from

Both readers had a first-page limit of ten.
A gain means the new first page includes every required message on a question where the old one did not.
A loss is the reverse.

| Question type | Questions | Gains | Losses |
| --- | ---: | ---: | ---: |
| Changing facts | 404 | 32 | 3 |
| Implicit connections | 117 | 2 | 5 |
| Preferences | 400 | 1 | 6 |
| Assistant facts | 409 | 1 | 4 |
| User facts | 327 | 0 | 5 |
| Abstention with labeled evidence | 307 | 0 | 2 |

The new rule gives another conversation a chance to supply a correction.
It can also cut off a useful reply within the leading conversation.
In a separate calculation, requiring at least two hits when available would raise questions with any evidence to 1,930 and complete evidence to 1,914.
That would require 4,978 citations and lower micro precision to 44.21%.
We kept shorter pages for this opt-in mode.
Ordinary pages remain available without the flag.

## Transfer to other personas

Each pair compares the prior and new brief readers on the same questions.
First hit counts a relevant message at position one.
Complete counts all required messages on page one.
The last column shows complete coverage after continuing to five positions.

| Persona | Questions | First hit | Complete | Returned | Micro precision | Complete at five |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Published | 387 | 346 / 353 | 379 / 386 | 1,030 / 716 | 41.94% / 61.31% | 383 / 385 |
| Second | 378 | 341 / 344 | 365 / 368 | 1,171 / 797 | 36.12% / 53.45% | 367 / 370 |
| Third | 414 | 370 / 369 | 400 / 399 | 1,136 / 800 | 41.55% / 58.88% | 406 / 406 |
| Fourth | 390 | 343 / 341 | 370 / 370 | 1,133 / 794 | 37.33% / 53.27% | 379 / 381 |
| Fifth | 395 | 352 / 349 | 375 / 377 | 1,164 / 737 | 36.60% / 58.07% | 383 / 383 |

We selected the rule on the published persona and froze it before replaying the other four.
The second through fourth appeared in the earlier experiment.
Across those four evaluation personas including the fifth, complete first pages rose from 1,510 to 1,514 while questions with any evidence fell from 1,540 to 1,529.
The fifth persona is the next with files in all six sampled categories.
Of 517 questions, 395 had exact evidence matches covering 448 labeled positions.
One question repeated text from an earlier scored persona.
Excluding that question at zero-based index 258, complete first pages rose from 374 to 377 of 394, with seven gains and four losses.
All five personas share a generator.

On the 470 [LongMemEval-S histories](passage-ranking.md#paired-replays) with only user messages embedded, every first page retained its previous ten citations in order.
The missing-vector safeguard still applied.

## Interpreting the published sample

The new first pages met all 52 [ledger thresholds](../README.md) derived from the [published ConvoMem retrieval run](../public-benchmarks/convomem.md#same-questions-and-evidence), including six ties at the ceiling.
The three previously unmet scores were micro precision at five (63.66% against 58.76%), micro precision at ten (61.31% against 55.04%) and mean precision on implicit connections at ten (58.76% against 53.64%).
Precision divides by the number returned.
A system returning one relevant result can score higher than one returning the same result plus nine alternatives.
At matched depth the new reader still meets 42 thresholds.
The 52 applies to variable pages on the development sample only.
This evaluation does not establish a general competitive lead or measure answer quality.

## Selection rule

We screened 5,184 combinations of ranking adjustments and score gaps on cached candidates, then 864 variations with additional matches from another conversation.
A final grid included 864 settings before removing duplicates, varying the treatment of direct questions, thresholds and whether to widen the margin for neutral queries.
The chosen rule keeps the top ten as its search window.
It adds up to 0.04 for the first 300 characters, subtracts 0.03 for a question mark and doubles the acknowledgment penalty to 0.10.
The existing detail and update signals still apply.

If the two leaders are within 0.07, the reader keeps other hits within 0.075 of the second score.
For neutral queries the first margin widens to 0.13.
The best other conversation can qualify within 0.35 of the leader, together with its own hits within 0.11 of its best score.
For queries containing "you", the highest-scoring message from the opposite user or assistant role can qualify within 0.25.
The reader preserves score order within each of the selected and deferred groups.
These signals can surface a correction without establishing its chronology or truth.

## Runtime

On the [ten-million-passage fixture](../public-benchmarks/convomem.md#measurement-conditions), we compared brief mode before and after in alternating order with four warmup and 100 measured pairs per query.
We used a fixed vector, a limit of ten and no application cache or inference.
Both readers returned the same 512 citations per query in the same order across pages.
This measures overhead on two synthetic queries with unchanged results.

| Query | Median ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: |
| Mixed | 9.06 / 9.05 | 9.53 / 9.54 | 9.65 / 9.84 |
| Overlapping | 15.83 / 15.90 | 16.62 / 16.75 | 16.82 / 16.89 |

## Reproduce

Run these offline checks from the repository root.

```sh
node experiments/memory-bench/compare-brief-updates.mjs
node --test tests/memory-bench.test.mjs
```

For live scoring, follow the [disposable database setup](../README.md#how-to-run-it) and use the [download block](../public-benchmarks/convomem.md#reproduction) with the current manifest.
Stop before its historical replay loop.
Use the pinned LongMemEval input at `$dir/s.json`.
The comparison checks controls, labels, page sizes and citation positions against the recorded results.
We reused cached q8 vectors from the same batches.
The fifth control used the current harness with the reader from `d474aaa`.
The other controls come from the previous release.

```sh
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
for sample in published second third fourth fifth; do
  node experiments/memory-bench/convomem.mjs "$dir" "$sample" --brief > "$dir/$sample.jsonl"
done
node experiments/memory-bench/compare-brief-updates.mjs "$dir/published.jsonl" "$dir/second.jsonl" "$dir/third.jsonl" "$dir/fourth.jsonl" "$dir/fifth.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --passages --brief > "$dir/cross.jsonl"
```

Use the [prior comparison command](brief.md#reproduce) to verify the LongMemEval positions against the stored rankings.
