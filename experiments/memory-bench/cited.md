# Opening ranked originals in one call

Use the cited view in v0.132.0 when the agent plans to verify every requested hit.
The preview workflow is still useful when the agent wants to choose a subset or refine the search first.
No ranking rule changes.

## Paired results on December 17, 2026

Each group has eight queries.
The first policy opens one hit per query with up to one neighbor per side.
The second opens four hits per query with no neighbors.
Both allow 2000 UTF-16 units per passage.
The control uses the shortest allowed previews, deduplicates evidence IDs, then opens up to ten originals per call.
The cited view opens the same evidence in the ranking snapshot and shares overlapping passages and source details.

| Workload | Calls before / cited | Total response tokens before / cited | Reduction | Median ms before / cited |
| --- | ---: | ---: | ---: | ---: |
| LoCoMo with neighbors | 66 / 33 | 235,277 / 116,342 | 50.6% | 20.61 / 19.35 |
| LoCoMo four hits | 137 / 33 | 402,402 / 182,228 | 54.7% | 24.51 / 19.50 |
| 10M scoped with neighbors | 24 / 12 | 79,403 / 37,534 | 52.7% | 10.91 / 9.80 |
| 10M scoped four hits | 60 / 12 | 141,384 / 45,525 | 67.8% | 14.00 / 9.17 |

The [recorded run](data/cited.jsonl) is the second of two runs with identical counts.
All 90 groups used fewer tokens.
The percentages are totals per workload, without a guarantee for individual queries.
The first implementation included explicit null ordinals and continuation fields even for complete legacy passages.
That saved only 46.1% and 47.5% in the two neighbor workloads.
The final encoding keeps explicit citation offsets and indicates every partial passage with its total length.

The comparison restores omitted defaults and checks every returned original and its attribution against the preview workflow.
It compares 1,794 ranked hits and 2,465 passages counting reused windows, plus ordering and pagination.
Timing alternates the first arm and uses the local MCP handler with a simulated grant.
Ten of 33 public groups and six of twelve synthetic groups with neighbors were slower.
All four-hit groups were faster.
The synthetic queries scope to known episodes, excluding the cost of discovering an episode.
We count one copy of each MCP text response with o200k_base.
Network latency, model input requests, tool definitions, answer generation and client handling of structured copies are outside the comparison.
This is an internal cost comparison.

## Ranking controls

The [publisher's report](https://github.com/Markgatcha/memos/blob/a2e30a68004fa5746297387bbee82e3f1966f558/docs/artifacts/convomem-525-retrieval.json) on main matched the pinned SHA-256 again on December 17.
We queried the two ranking modes together on the [eight public samples](message-ties.md) and checked 46,402 returned positions against the original speaker, source, episode, offsets and text.
Across all 3,131 questions with identified evidence the ordered results matched the v0.130.0 controls.
Direct message retrieval still reaches 27 of 52 numerical thresholds on the publisher's sample, with 370 of 387 complete at ten.
The [comparison limits](messages.md#how-close-is-the-result) still apply.
The separate spare-slot policy is outside this run.

## Reproduction

Use the [same ten public histories and synthetic cluster](explore.md#reproduction).
Pipe only the public or synthetic responses to the counter and retain the aggregates.
Use a loopback disposable database for the [pinned ConvoMem samples](message-ties.md#timing-and-reproduction).
Compare every sample with the ordinary invocation, omitting both optional flags for the control.

```sh
set -euo pipefail
count_tokens() {
  uv run --no-project --with tiktoken==0.12.0 python experiments/memory-bench/cited.py
}
node experiments/memory-bench/explore.mjs --cited "$dir/locomo10.json" "$dir/probes.jsonl" | count_tokens
node experiments/memory-bench/explore.mjs --cited --scale "$socket_dir" "$port" | count_tokens
for sample in published second third fourth fifth sixth seventh eighth; do
  node experiments/memory-bench/convomem.mjs "$convo" "$sample" > "$dir/$sample.control.jsonl"
  node experiments/memory-bench/convomem.mjs "$convo" "$sample" --cited > "$dir/$sample.cited.jsonl"
  cmp "$dir/$sample.control.jsonl" "$dir/$sample.cited.jsonl"
done
```
