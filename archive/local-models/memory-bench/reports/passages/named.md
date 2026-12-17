# Brief search for a named speaker

For neutral questions that name a speaker on a visible citation, v0.112.0 favors first-person language, matching speakers and distinctive topic words in the first ten results.
This can bring a short answer ahead of a long question about it.
The ordinary passage reader, eligibility and source attribution are unchanged.

Compare against v0.111.1 at commit 3a8b995.
Both versions use the same q8 query vector and the same indexed text per turn on a disposable PostgreSQL database with exact vector search.
Each nonempty text turn includes the session timestamp and speaker, following the [Agent Memory Bench replay](../public-benchmarks/probes.md).
The scorer checks all 1,986 questions in the ten public LoCoMo histories.
All 446 adversarial questions count toward context size only.
No model generated or judged answers in this comparison.

## Evidence coverage

The first hit counts any annotated turn at rank one.
All other depths require every distinct annotated turn.
Fixed depths use the ranking after continuing from the returned offset when necessary.
The variable first page uses a limit of ten.
All returned IDs, text and attribution matched the ordinary reader after accounting for order.
A second page can still be necessary to find a missing detail or a correction.

| Depth | Previous / 1,540 | Current / 1,540 | Gains | Losses |
| --- | ---: | ---: | ---: | ---: |
| First hit | 544 | 735 | 265 | 74 |
| Complete at two | 576 | 733 | 203 | 46 |
| Complete at five | 775 | 903 | 154 | 26 |
| Complete first page | 884 | 898 | 74 | 60 |
| Complete at ten | 987 | 987 | 0 | 0 |

At full depth the same 553 answerable questions still lacked complete annotated evidence.
Four had no annotations.
Split references on spaces and semicolons and count unresolved references as missing.
Do not infer correct answers or refusals from citation matches.

Across all questions the median estimated first-page context fell from 483 to 279 tokens and the mean from 468 to 319.
Measure newline-joined citation text using the same character estimator as the public replay.
Actual tokenization and tool metadata can change this cost.
The estimate excludes subsequent reads.

## Transfer and regressions

We screened weights and page boundaries on the first six histories, including the public probe sample.
The first version reduced the public median to 121 tokens but dropped complete support from 56 to 51, so we widened the margin for questions likely to need multiple turns.
We inspected the remaining four histories separately and then fixed a word boundary that confused words such as "allergic" with "all".
These are development and transfer checks on previously studied histories.

| Histories | Answerable | First hit before / after | Complete at five | Complete first page | First-page gains / losses | Median tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First six | 885 | 332 / 428 | 446 / 514 | 510 / 518 | 42 / 34 | 487 / 281 |
| Last four | 655 | 212 / 307 | 329 / 389 | 374 / 380 | 32 / 26 | 480 / 273 |

Temporal first pages lost one complete set overall, with eight gains and nine losses.
Multi-hop coverage improved from 52 to 60 of 282 but median context rose from 508 to 546.
Open-domain coverage improved from 27 to 31 of 96 and median context rose from 532 to 563.
Single-hop coverage improved from 570 to 573 of 841.
Only ten histories are represented, so these differences can depend heavily on which speakers and questions are included.

## Agent Memory Bench overlap

The separate [120-question replay](../public-benchmarks/probes.md) produced identical brief pages to the corresponding questions in each version's full run.
The other three modes kept their ordered IDs.
Complete first-page support went from 56 to 57 of 92 answerable questions, and any support from 67 to 68.
The median across all 120 fell from 506 to 312 estimated tokens, still above the 106 target.
Local brief latency was 9.9 ms at p50 and 12.0 ms at p95 with the replay's resident models.
The timing excludes transport and startup and uses different hardware from the published systems.
The replay checks retrieval only and cannot establish an answer-quality lead.

## Reproduce

Run `node experiments/memory-bench/compare-named.mjs` for both stored comparisons.
For a fresh run, follow the [probe instructions](../public-benchmarks/probes.md#reproduce) to set up the disposable local database, get both pinned inputs and create replay.jsonl.
Set previous to a checkout of 3a8b995 with its dependencies installed.

```sh
EMBEDDING_DTYPE=q8 node experiments/memory-bench/named.mjs "$dir/locomo10.json" "$previous" > "$dir/named.jsonl"
node experiments/memory-bench/compare-named.mjs "$dir/named.jsonl" "$dir/replay.jsonl"
```

The full run verifies both page sequences against ordinary passage results before recording positions and lengths.
The offline comparison checks the question order, both permutations, and the overlap with the independent probe run.
A rerun can change timings.
