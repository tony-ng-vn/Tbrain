# Breaking ties in message search

In v0.129.0 a reply could miss the first page because its ID sorted after shorter messages with the same relevance.
Even equal weights could differ in the last decimal places when a sum of thirds competed with a whole.
Version 0.130.0 rounds message relevance to twelve decimal places and breaks ties using the existing distinct-word preference before selecting the first five and again in the final order.
For user and assistant turns, 12 or fewer distinct indexed words count the same and the preference saturates at 24.
The last tie-break remains the ID.
Only the first five receive a boost over a stronger word match.
The word count now comes from the indexed words already in the candidate list, removing the separate lookups for the first five.

Check short corrections and subsequent pages before relying on the top result.
A longer answer can be wrong.
Literal, exact and episode search keep their ranking rules.

## Public retrieval comparison

The [published ConvoMem report](https://github.com/Markgatcha/memos/blob/a2e30a68004fa5746297387bbee82e3f1966f558/docs/artifacts/convomem-525-retrieval.json) still matched the pinned bytes on 2026-12-17.
Its [reference limitations](messages.md#how-close-is-the-result) still apply.
We used the same 387 scored questions and a ten-message limit.
The optional [spare-slot policy](remaining.md) counts each neighbor against that limit after all direct hits.
Use one setting for the whole comparison.

| Measure | Direct before / after | Spare slots before / after |
| --- | ---: | ---: |
| Complete evidence at five | 343 / 351 | 344 / 352 |
| Complete evidence at ten | 368 / 370 | 371 / 373 |
| Mean precision at ten | 12.76% / 12.82% | 10.99% / 11.05% |
| Mean reciprocal rank at ten | 83.62% / 84.66% | 83.75% / 84.80% |
| Numerical thresholds met | 24 / 27 | 30 / 33 |

One additional question about an assistant reply accounts for three new thresholds at ten.
Hit rate, mean evidence recall and complete evidence recall for assistant facts all reached 100% on this sample.
These are correlated measures and the comparison does not establish superiority on another dataset or answer quality.
Precision at ten remains far below the 55.04% target.

## Transfer and regressions

The first seven samples informed the choice of tie-break.
A simulation giving rare terms more weight lost four complete sets at ten on the published sample.
Preferring the number of matching terms on ties also lost complete sets on the additional samples.
We kept the existing 12 to 24 word range and then fetched the next previously unused persona from the [pinned dataset](https://huggingface.co/datasets/Salesforce/ConvoMem/tree/e3e9b39115b02346824c70d349350de738f8be41).
Of its 497 questions, 378 had identifiable support.
The remaining questions are excluded under the same matching rule as the original comparison.

The [paired results](data/message-ties.jsonl) give each count as before, after and previously successful questions lost.
Position one requires one relevant ID.
Positions five and ten require all supporting IDs.
The table gives direct message results.

| Sample | Scored | First hit | Complete at five | Lost at five | Complete at ten |
| --- | ---: | ---: | ---: | ---: | ---: |
| Published | 387 | 293 / 296 | 343 / 351 | 1 | 368 / 370 |
| Second | 378 | 295 / 298 | 329 / 335 | 1 | 347 / 349 |
| Third | 414 | 339 / 341 | 370 / 377 | 2 | 389 / 393 |
| Fourth | 390 | 310 / 313 | 350 / 355 | 2 | 366 / 368 |
| Fifth | 395 | 307 / 309 | 341 / 349 | 1 | 364 / 368 |
| Sixth | 394 | 298 / 302 | 347 / 359 | 1 | 366 / 369 |
| Seventh | 395 | 287 / 289 | 348 / 360 | 1 | 372 / 375 |
| Eighth, held out | 378 | 285 / 286 | 337 / 338 | 3 | 351 / 355 |

Across 3,131 questions, 21 first hits improved and one regressed.
At five we gained 71 complete sets and lost 12.
At ten we gained 24 and lost none, both with and without spare slots.
The new replay verified 49,142 citation reads including episode controls and neighbors.
All episode rankings matched.
Median text for ten direct hits increased from 1,513 to 1,552 UTF-16 units per question, summing returned texts without separators, including the speaker prefix and excluding metadata.
We did not measure tokens.

## Timing and reproduction

The [continuation replay](continuation.md#reproduction) used 385325a as the control on local PostgreSQL 17.
All 900 public searches had identical pages on the named-speaker LoCoMo histories.
The median two-page message search moved from 3.264 to 3.279 ms.
On ten million synthetic passages the median episode-scoped pair rose from 2.259 to 2.967 ms, while broad p95 rose from 796.408 to 801.614 ms.
Each version was faster on half the synthetic pairs and all 400 citations reopened.
See the [timings](data/message-ties-timing.jsonl) for all modes.

For a separate warm check, use the same 20 item IDs and the same 20 scoped searches for `project`.
Request ten compact message hits in a single call with a fresh ranking cache.
Warm each version once per query, then alternate order for four paired measurements per query, reversing the initial order on successive queries.
Median time was 1.551 / 1.573 ms for IDs and 1.612 / 1.605 ms within an episode.
All 220 citation reads matched.
These measurements exclude transport and give no reliable speed advantage.

Use the [public fixture download](messages.md#reproduction) with the current eight-persona manifest and a disposable local database.
Run the current benchmark from each checkout, using the current manifest and runner in the older checkout as well so it recognizes the eighth persona.
Keep the two sets of output separate.
For each sample, match rows by index and verify identical gold IDs and episode ranks.
Count a loss when the earlier version had all required IDs at the cutoff and the later one did not.
For the optional page score append the neighbor positions after the direct positions in each row.
The final two commands rescore the current published sample from the stored IDs.

```sh
for sample in published second third fourth fifth sixth seventh eighth; do
  node experiments/memory-bench/convomem.mjs "$dir" "$sample" --remaining > "$dir/$sample.jsonl"
done
node experiments/memory-bench/compare-convomem.mjs --messages
node experiments/memory-bench/compare-convomem.mjs --remaining
```
