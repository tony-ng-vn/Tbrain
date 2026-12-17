# Shorter first pages for local passage search

In v0.104.0, [brief search](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/docs/tbrain.md#a-shorter-first-page) put a supporting message first on 1,400 of 1,569 questions across four ConvoMem personas.
Ordinary passage search did so on 1,346.
Brief search gained 74 first hits and lost 20.
It returned 4,470 citations on the first page with a limit of ten, down from 15,673.
This raised micro precision from 11.45% to 39.15% but deferred required evidence on 45 questions.
Continuing to ten recovered every deferred message in these replays.
Use ordinary pages when you need the history behind a decision.

See [updates across conversations](brief-updates.md) for the next release and the fifth persona.

## What changed at the same depth

The first hit counts any supporting message in position one.
Complete coverage requires every labeled message.
Each pair shows ordinary search followed by brief search after following the returned offset to the same depth.
The parenthetical numbers count complete gains and losses at five.

| Sample | Questions | First hit | Complete at five | Complete at ten |
| --- | ---: | ---: | ---: | ---: |
| Published | 387 | 333 / 346 | 376 / 383 (+7, -0) | 386 / 386 |
| Second | 378 | 325 / 341 | 369 / 367 (+2, -4) | 377 / 377 |
| Third | 414 | 355 / 370 | 403 / 406 (+4, -1) | 412 / 412 |
| Fourth | 390 | 333 / 343 | 376 / 379 (+3, -0) | 384 / 384 |

At ten the two rankings contain the same message IDs for every question by design.
At five the second persona regressed despite its better first result.
On the [470 LongMemEval-S histories with only user messages embedded](passage-ranking.md#paired-replays), brief search returned ten messages on every first page.
All positions, including order, matched the ordinary reader, with complete coverage on 411.

## What a reader sees before continuing

The first page can contain fewer than the requested ten messages.
Precision averages the fraction relevant per question.
Micro precision counts all relevant positions divided by all positions returned.
The difference reflects longer pages with lower precision.

| Sample | Pages shortened | Returned | Precision | Micro precision | Complete | Deferred |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Published | 379 | 1,030 | 68.45% | 41.94% | 379 | 7 |
| Second | 372 | 1,171 | 61.03% | 36.12% | 365 | 12 |
| Third | 409 | 1,136 | 66.39% | 41.55% | 400 | 12 |
| Fourth | 384 | 1,133 | 62.07% | 37.33% | 370 | 14 |

Across all four samples, 36 of the 45 deferred cases involved changing facts and five involved implicit connections.
A single strong match can hide either an earlier plan or its correction.
Even after continuing, ten questions lacked complete evidence in the ordinary top ten.
Reordering cannot fix those misses.

On the [published sample](../public-benchmarks/convomem.md#same-questions-and-evidence), the first page cleared 49 of the 52 [half-error thresholds](../README.md) derived from the published message rankings.
At matched depth both rankings cleared 42, including ties at the ceiling.
The difference in result counts makes the 49 a diagnostic for variable pages.
It does not establish a lead on a fixed-size retrieval task.
The remaining short-page gaps are micro precision at five (47.73% against 58.76%), micro precision at ten (41.94% against 55.04%) and average precision on implicit connections at ten (42.21% against 53.64%).
We measured retrieval only and did not test answer correctness or abstention.

## Selection and limits

We screened 1,008 combinations of score adjustments and cutoffs on cached candidates for the published persona.
We chose a high-coverage result among the options meeting the most thresholds, tightened word boundaries and froze the rule before the live replays.
This selection makes the published sample optimistic.
The second and third personas were used in prior work.
The fourth is the next persona present across all six sampled categories.
Its 514 questions included 390 with exact speaker and text matches and 443 relevant message positions.
None of those 390 question strings appeared in the other scored samples.
All four personas share a generator.

Brief mode keeps the [ordinary ranking](passage-ranking.md#how-the-ranking-changed) if any eligible keyword match lacks an embedding.
Otherwise it adds 0.003 per distinct term up to 40, subtracts 0.05 for acknowledgment openings and adds 0.03 for possible update language.
It examines up to 700 characters of each of the first ten messages.
If first beats second by more than 0.14, it returns one hit.
Otherwise it stops before the first hit more than 0.08 below second.
For specific English questions such as "when" and "how many", these gaps widen to 0.20 and 0.11.
If no gap qualifies, the requested page size applies.
The cues can misclassify short answers and have no measured benefit in other languages.

## Cost

We compared ordinary and brief search on the [ten-million-passage fixture](../public-benchmarks/convomem.md#measurement-conditions) after the accuracy runs.
We alternated order for four warmup and 100 measured pairs per query, requesting ten hits with a fixed query vector, no model inference and no application cache.
Both modes returned the same 512 citations in order when paged, for both queries.
These small timing differences do not demonstrate a speedup.

| Query | Median ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: |
| Mixed | 9.00 / 9.13 | 9.64 / 9.53 | 9.78 / 9.60 |
| Overlapping | 15.65 / 15.62 | 16.48 / 16.58 | 16.59 / 16.80 |

## Reproduce

Run the offline checks from the repository root.

```sh
node experiments/memory-bench/compare-brief.mjs
node --test tests/memory-bench.test.mjs
```

To reproduce this ranking, use commit `d474aaa`.
For live runs follow the [loopback database setup](../README.md#how-to-run-it) and [download block](../public-benchmarks/convomem.md#reproduction) using the current manifest.
Stop before the historical replay loop and put the pinned LongMemEval input at `$dir/s.json`.
We reused cached document vectors from the same q8 batches.
The harness can regenerate them.
The comparison checks the controls, labels, positions and first-page lengths.
The last command checks the LongMemEval run against the prior ranking.

```sh
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
for sample in published second third fourth; do
  node experiments/memory-bench/convomem.mjs "$dir" "$sample" --brief > "$dir/$sample.jsonl"
done
node experiments/memory-bench/compare-brief.mjs "$dir/published.jsonl" "$dir/second.jsonl" "$dir/third.jsonl" "$dir/fourth.jsonl"
node experiments/memory-bench/episodes.mjs "$dir/s.json" --all-users --passages --brief > "$dir/cross.jsonl"
node --input-type=module <<'JS'
import {readFileSync} from "node:fs";
import {compareRanking} from "./experiments/memory-bench/compare-passage-ranking.mjs";
const load=name=>readFileSync(process.env.dir+"/"+name+".jsonl","utf8").trim().split("\n").map(JSON.parse);
const prior=["published","second","third"].map(name=>load(name).map(({brief,continued,...row})=>row));
compareRanking(undefined,[...prior,load("cross")]);
JS
```
