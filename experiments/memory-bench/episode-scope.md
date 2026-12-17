# Searching inside a previous hit

On the [ten-million-passage fixture](../../archive/local-models/memory-bench/reports/runtime/expansion.md), start with one unique identifier, look up another identifier 139 passages later in the same episode and open its original citation.
Only the second query changes.
Version 0.122.0 searches the whole archive again.
The new version passes the episode ID returned by the first lookup.
Both arms use exact search and the same database with the [optional index](exact.md).

| Local time in ms | Previous median | Scoped median | Previous p95 | Scoped p95 |
| --- | ---: | ---: | ---: | ---: |
| First search | 63.17 | 63.34 | 78.16 | 76.32 |
| Second search | 64.23 | 1.06 | 70.90 | 2.12 |
| Read citation | 0.53 | 0.40 | 0.81 | 0.62 |
| Whole path | 127.95 | 65.26 | 149.74 | 78.61 |

Across [40 paired trials](data/episode-scope.jsonl) the complete responses were identical including citation IDs and text.
Each of 20 distinct episodes ran twice in opposite order on a shared, read-only PostgreSQL 17 snapshot.
The first search got slightly slower at the median.
The whole path was faster in all 40 pairs but its median speedup was only 1.96x.
Response bytes were unchanged and the scoped request adds an ID.
Neither request tokens nor answer quality were measured.
Timing includes search and read calls on an open connection, excluding transport and agent reasoning.
Synthetic messages are short, with 200 per episode and globally unique known clues.
A mistaken scope can miss relevant material in other episodes.
Broaden the search again if the episode does not establish the answer.
This does not establish performance on very long episodes, common words or a matched competitor protocol.

Run from the checkout against the disposable fixture.
Use a separate checkout of 915a9ef with dependencies installed as the control.
The final argument is its absolute path.
The script rejects inference calls and checks both pages and citation readback before writing each row.
Only timings, response sizes and digests are retained.

```sh
node experiments/memory-bench/episode-scope.mjs "$socket_dir" "$port" "$control" > /tmp/episode-scope.jsonl
```
