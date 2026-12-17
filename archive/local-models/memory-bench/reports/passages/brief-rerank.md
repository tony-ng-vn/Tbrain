# Local scoring for brief passages

The optional [speaker reranker](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/docs/tbrain.md#optional-local-scoring-for-a-named-speaker) trades additional local inference time for a better first citation and a smaller typical first page.
Ordinary brief search remains the default when requesting brief results.

## Protocol

Compare the two readers on the [timestamped LoCoMo setup](named.md).
The first-hit metric credits a single annotated turn.
Other depths require every annotated turn.
Fixed depths use continuation when necessary.
The first page has a maximum of ten.
The cost estimate counts the newline-joined citation text, excluding tool metadata and later reads.
It includes all 1,986 questions.
The retrieval denominator includes all 1,540 answerable questions, including unresolvable annotations as misses.
The 446 adversarial questions do not earn retrieval credit.

We screened model depth, weighting and page boundaries on histories two through six.
The first history overlaps the public replay.
We compared several cutoffs across these histories and the remaining four, so all results are exploratory.
A single-citation cutoff lost support on other histories.
The final rule preserves two citations when available even with a strong lead.

The scorer uses the brief order to form deterministic batches of up to ten excerpts, clipped to 500 characters each and then tokenized with the question.
It adds two points to the model logit for a matching speaker.
A lead of at least 1.5 points allows a two-citation page unless a broad question cue applies.
Other scored pages keep at least three results and at least the original brief count, bounded by available hits and the requested limit.
These scores are ranking signals and cannot establish factual confidence.
Every scored result is still an original citation.

## Evidence and cost

| Measure | Brief / 1,540 | Reranked / 1,540 | Gained | Lost |
| --- | ---: | ---: | ---: | ---: |
| First hit | 735 | 834 | 165 | 66 |
| Complete at two | 733 | 779 | 92 | 46 |
| Complete at five | 903 | 921 | 43 | 25 |
| Complete first page | 898 | 911 | 39 | 26 |
| Complete at ten | 987 | 987 | 0 | 0 |

Median first-page context fell from 279 to 152 estimated tokens.
Mean context fell from 319 to 283.
The same ten citations remained accessible for every question.
Reranking cannot recover missing candidates.

| Sample | Answerable | First hit before / after | Complete first page | Median tokens |
| --- | ---: | ---: | ---: | ---: |
| First history | 152 | 70 / 81 | 91 / 91 | 307 / 166 |
| Histories two through six | 733 | 358 / 407 | 427 / 435 | 279 / 150 |
| Last four | 655 | 307 / 346 | 380 / 385 | 273 / 153 |

Open-domain first hits fell from 26 to 19 of 96 even though complete first-page coverage stayed at 31.
Temporal first-page coverage fell from 234 to 232 of 321.
Multi-hop and single-hop first pages gained five and ten complete sets respectively.
The full set of ten still missed complete evidence for 553 answerable questions.

## Separate public replay

The [120 logged questions](../public-benchmarks/probes.md) belong to the first history and do not provide independent evidence of generalization.
All probe pages matched the corresponding full-run rankings.
The separate replay used resident q8 models with three extra scoring workers, new query inference and no ranking cache.
Across 92 answerable questions both versions returned some support on 68 and complete support on 57.
Median estimated context across all 120 fell from 312 to 182 tokens, above the 106 target.
Median search latency rose from 9.9 to 21.9 ms and p95 rose from 12.0 to 24.7 ms.
The numerical targets are 19.15 and 22.15 ms respectively.
The count of complete results arriving within 22.15 ms fell from 57 to 41.
These local runs exclude startup and transport and do not establish a lead against other systems.
The replay does not measure answer quality or refusals.

## Transfer check

We tried unrestricted scoring on cached first-ten rankings from the [five ConvoMem personas](brief-updates.md).
Complete first-page matches fell from 1,900 to 1,492 of 1,964, including a fall from 380 to 198 of 404 on changing facts.
We discarded that version.
The shipped rule requires a neutral question and a matching full speaker label on an eligible citation.
On all 1,964 saved shortlists the final scoring step preserved order and page length without invoking the model.
This check reuses the existing candidates, so it isolates the new step and does not remeasure database retrieval.

## Reproduce

For the historical page rules in this report, use commit `b65152f` for the live replays.
For the current reader, follow the [supporting citation comparison](support.md#reproduce).

Run `node experiments/memory-bench/compare-brief-rerank.mjs` to check stored permutations, page sizes, overlapping probe rankings and costs.
For live reads, follow the [probe setup](../public-benchmarks/probes.md#reproduce) to obtain the pinned input files and configure a disposable local database.
Run the two replays separately to avoid competing with the timing run.

```sh
export EMBEDDING_DTYPE=q8 TBRAIN_RERANK_WORKERS=3
node experiments/memory-bench/named.mjs "$dir/locomo10.json" --rerank > "$dir/ranked.jsonl"
node experiments/memory-bench/probe-bench.mjs "$dir/locomo10.json" "$dir/probes.jsonl" --rerank > "$dir/probes-ranked.jsonl"
node experiments/memory-bench/compare-brief-rerank.mjs "$dir/ranked.jsonl" "$dir/probes-ranked.jsonl"
```

For the transfer check, set convo to the directory containing the [ConvoMem fixture files](../public-benchmarks/convomem.md) for the five personas.

```sh
for sample in published second third fourth fifth; do
  EMBEDDING_DTYPE=q8 node experiments/memory-bench/convomem.mjs "$convo" "$sample" --check-brief
done
```
