# Reusing a wide passage shortlist

A [wide brief search](../passages/wide-passages.md) can return two citations before scoring the second batch.
The previous reader discarded the database ranking in that case.
Even a repeat of the same short page required the database to rank the entire eligible set again.

The resident reader now saves the original candidate IDs in scoring order, the first two ranked IDs and a lookahead ID.
It also saves the page boundary and embedding coverage indicator needed to replay the same scoring decision.
The ranking cache stores no query or citation text.
Only the first two positions can be served directly while scoring is unfinished.
Requests beyond them reread the full candidate set in its original order and finish scoring.
Once the full order is known, later requests can read just the requested page and one extra message.
This smaller read also applies to short ordinary brief pages.

Every reuse runs a database query with the existing snapshot and identity checks and reads current attribution.
If the snapshot changes, a row disappears or the requested range exceeds the saved shortlist, the reader ranks again.
A failed scoring attempt leaves the short page available for retry.
The reader keeps separate entries for filters and scoring modes.

## Paired replay

Compare against `e7672de` on the [120 public questions](../public-benchmarks/probes.md) with PostgreSQL 17, exact vector search and resident q8 models on an M4 Pro.
Each reader starts with empty ranking and score caches per question.
The readers share a precomputed question vector and a read-only repeatable snapshot.
Request ten, repeat the first page and follow the returned offset through twenty.
The readers alternate which runs first on each question and switch for the second pass.
The [forward](../../results/runtime/resume.jsonl) and [reverse](../../results/runtime/resume-reversed.jsonl) records include ordered citation IDs, database read sizes and times.

The 54 questions that deferred scoring each avoided two additional database rankings.
All 54 repeats and all 54 continuations in this group were faster in both runs.
The median repeat took about one quarter of the previous time in the forward run and less than one fifth in the reverse run.
Continuation still needs the second model batch.
The remaining 66 questions already had a complete order after the first search.

| Group | Request | Forward median before / after (ms) | Reverse median before / after (ms) |
| --- | --- | ---: | ---: |
| All 120 | First | 19.313 / 18.926 | 19.000 / 19.188 |
| All 120 | Repeat | 1.013 / 0.745 | 0.935 / 0.689 |
| All 120 | Continue | 0.688 / 0.668 | 0.651 / 0.619 |
| Deferred 54 | First | 15.241 / 15.275 | 15.174 / 15.362 |
| Deferred 54 | Repeat | 3.166 / 0.793 | 3.279 / 0.582 |
| Deferred 54 | Continue | 14.966 / 12.611 | 14.775 / 12.625 |

Across all 120 questions, p95 repeat time fell from 3.493 to 0.960 ms and from 3.634 to 1.006 ms.
The p95 for continuation fell from 16.383 to 13.900 ms and from 16.029 to 13.828 ms.
The first request showed no consistent median improvement.

The timing runs checked full response equality, including citation text, metadata and continuation offsets.
In a separate replay across all ten histories the new reader repeated every first page and continued through twenty.
The resulting 1,986 ranking records matched the previous release byte for byte.

Times include local database work, scoring and response formatting.
They exclude question embedding, process startup and transport.
A new CLI process cannot share the ranking cache.
These timings measure repeated access to a stable snapshot.
They cannot establish a speedup on a first query, a changing archive or another product.

## Reproduce

Use checkout `f2975c6` for the historical live comparison below.
For the current reader see [short replies](../passages/short-replies.md).

Run `node experiments/memory-bench/compare-resume.mjs` to validate the checked-in results.
For live replays, follow the [probe setup](../public-benchmarks/probes.md#reproduce) for the pinned files and disposable loopback database.
Set `dir` to the directory containing the two input files.

```sh
set -eu
bench=experiments/memory-bench
tmp=$(mktemp -d)
git archive e7672de scripts package.json | tar -x -C "$tmp"
ln -s "$PWD/node_modules" "$tmp/node_modules"
export EMBEDDING_DTYPE=q8 EMBEDDING_THREADS=6 TBRAIN_RERANK_WORKERS=3
node "$bench/named.mjs" "$dir/locomo10.json" --resume > "$tmp/resume.jsonl"
cmp "$tmp/resume.jsonl" "$bench/data/wide-passages.jsonl"
node "$bench/time-resume.mjs" "$dir/locomo10.json" "$dir/probes.jsonl" "$tmp" > "$tmp/forward.jsonl"
node "$bench/time-resume.mjs" "$dir/locomo10.json" "$dir/probes.jsonl" "$tmp" --reverse > "$tmp/reverse.jsonl"
node "$bench/compare-resume.mjs" "$tmp/forward.jsonl" "$tmp/reverse.jsonl"
```
