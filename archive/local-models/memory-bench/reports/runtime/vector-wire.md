# Binary query vectors

The local archive reader sends 768 coordinates as a pgvector binary parameter.
The first two bytes give the dimension.
Two reserved bytes are zero.
The remaining 3,072 bytes hold network-order float32 values.
The reader hashes these bytes when identifying a cached ranking and keeps the other search options in the key.
A repeated read still checks the database snapshot and retrieves current citations.
No schema or stored embedding changes are needed.

## Comparison

The [forward](../../results/runtime/vector-wire.jsonl) and [reverse](../../results/runtime/vector-wire-reversed.jsonl) runs used the same [120 public questions](../public-benchmarks/probes.md) and 419 turns.
The median text parameter took 16,211.5 bytes.
Every binary parameter took 3,076 bytes, an 81% reduction at the median.
This measures only the question vector bound on a fresh ranking.
A cached read sends the stored IDs and snapshot stamp without a vector in either version.
The byte count excludes SQL, other parameters, protocol framing and responses.

Each reader used its own empty ranking cache for each question and then repeated the same search.
Both versions used a shared precomputed q8 question vector, one read-only repeatable snapshot on local PostgreSQL 17 and exact neighbor selection on an M4 Pro.
The first reader alternated on every question and switched for the second run.
The timers include parameter preparation, cache operations, database work and formatting ten passages.
They exclude model execution, startup and the caller's transport.
No reranker was enabled.

| Read | Run | Median text / binary (ms) | p95 text / binary (ms) | Faster with binary |
| --- | --- | --- | --- | --- |
| First | Forward | 3.028 / 3.003 | 4.004 / 3.664 | 65 of 120 |
| First | Reverse | 2.884 / 2.777 | 3.447 / 3.593 | 61 of 120 |
| Repeated | Forward | 0.604 / 0.568 | 0.862 / 0.760 | 68 of 120 |
| Repeated | Reverse | 0.558 / 0.541 | 0.718 / 0.661 | 62 of 120 |

All four responses per question matched, including text, attribution, read instructions and continuation.
The p95 for first reads rose in the reverse run.
The local latency differences are small and do not establish a speedup for a remote database.
The reduction in bytes is the consistent improvement.

## Reproduce

Run `node experiments/memory-bench/compare-vector.mjs` to check both stored runs against the previous passage IDs and print median and p95 pairs.
The live comparison needs the [pinned inputs and isolated loopback database](../public-benchmarks/probes.md#reproduce).
Set `dir` to the directory containing the two input files.
Run from the repository root.

```sh
set -eu
bench=experiments/memory-bench
tmp=$(mktemp -d)
git archive 5262d16 scripts package.json | tar -x -C "$tmp"
ln -s "$PWD/node_modules" "$tmp/node_modules"
export EMBEDDING_DTYPE=q8
node "$bench/time-vector.mjs" "$dir/locomo10.json" "$dir/probes.jsonl" "$tmp" > "$tmp/forward.jsonl"
node "$bench/time-vector.mjs" "$dir/locomo10.json" "$dir/probes.jsonl" "$tmp" --reverse > "$tmp/reverse.jsonl"
node "$bench/compare-vector.mjs" "$tmp/forward.jsonl" "$tmp/reverse.jsonl"
```

The [warm search test](https://github.com/tony-ng-vn/Tbrain/blob/c045af9a43b1f45310a33f67d4e4ca4922402436/tests/tbrain-warm-search.test.mjs) also compares the binary binding directly with PostgreSQL's `vector_send` output for the previous text input.
It covers both signed zeros, typed and ordinary arrays, opposite vectors sharing a question, and invalid inputs.

A separate [ten-history replay](../passages/brief-rerank.md#reproduce) at `b65152f` with six embedding threads and three extra ranking workers reproduced all 1,986 earlier first-page sizes and citation permutations.
That check includes reranking and continuation.
It does not time either operation.
