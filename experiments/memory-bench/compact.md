# Compact citation pages

On 2026-12-17 Tbrain v0.125.0 returned the same excerpts and citation IDs in both views across 900 paired MCP searches.
Compact pages leave full provenance for a follow-up read.
Choose the full view when comparing sources or revisions in bulk.

| Episode search | Full | Compact | Full plus read | Compact plus read |
| --- | ---: | ---: | ---: | ---: |
| Ten hits, up to five per episode | 2,958 | 1,179 | 3,270 | 1,490 |
| One hit, two neighbors per side | 1,087 | 512 | 1,399.5 | 825 |
| Three hits, up to five per episode, two neighbors per side | 3,112.5 | 1,333 | 3,413.5 | 1,649.5 |

Each cell is the median of 300 response token counts, with each first-hit read added to its own search before computing the final two columns.
With one read, the ten-hit workflow used 54% fewer tokens and the one-hit workflow used 41% fewer.
Additional source checks can reduce the savings.
The search-only result was at most half the full size in 298, 207 and 299 cases respectively.

## Scope and checks

The [per-query results](data/compact.jsonl) cover the 120 logged [Agent Memory Bench questions](probes.md) and the first 20 questions in each of the other nine public LoCoMo histories.
These are development inputs.
In the nine additional histories the ten-hit medians were 2,956 and 1,172 tokens before readback.
The runner checks the ordered IDs against the stored control for both original probe configurations.
Every search checks hit and neighbor IDs, episode membership, original text, speaker, role, timestamp and fidelity.
The 8,577 snippet occurrences include repeats and overlapping windows.
We verified the first citation in each pair through read_evidence with zero neighbors.

We counted the JSON text of one MCP response with o200k_base.
Both views use the same in-memory MCP transport, public fixture format and database contents.
The counts exclude requests, tool definitions, tracing, the transport envelope and any second copy of structured content.
The probe benchmark estimates injected snippets by character count and evaluates generated answers.
Its snippet budget is unchanged.
This measures the cost of inspection within Tbrain and cannot establish an external lead or answer quality.

## Scale check

The [40 paired trials](data/compact-scale.jsonl) use the [ten-million-passage fixture](episode-scope.md).
Both arms search for an exact identifier, follow a second identifier inside the same episode and read its citation.
The check compares both ordered sets of IDs, episode IDs, offsets, roles and text and the entire read response.
Median combined JSON size fell from 2,891 to 2,151 bytes.
Median local time was 67.65 ms full and 67.42 ms compact.
The p95 rose from 83.45 to 86.62 ms.
Compact was faster in only 21 of 40 pairs.
Both modes perform the same database work and this run does not establish a speedup.

## Reproduce

Use the [isolated local database](README.md#how-to-run-it) and the two [pinned downloads](probes.md#reproduce).
The Python counter is only for this experiment.
Pipe the public replies directly to it and retain only the resulting counts and hashes.

```sh
set -o pipefail
node experiments/memory-bench/compact.mjs "$dir/locomo10.json" "$dir/probes.jsonl" |
  uv run --no-project --with tiktoken==0.12.0 python experiments/memory-bench/compact.py > "$dir/compact.jsonl"
cmp "$dir/compact.jsonl" experiments/memory-bench/data/compact.jsonl
node --test tests/memory-bench.test.mjs
node experiments/memory-bench/episode-scope.mjs "$socket" "$port" --compact
```

The last command requires the separate synthetic scale database.
Compare its digests and byte counts because timings vary.
