# Exact search on ten million passages

A model-free archive search should be able to find code, a distinctive spelling or a literal phrase, then open the cited original.
On the [synthetic scale fixture](../../archive/local-models/memory-bench/reports/runtime/expansion.md), 20 distinct seven-digit item identifiers each returned one passage.
All 20 read instructions reproduced the returned ID and text.
The first attempt found its item but could not open it because the synthetic UUID lacked standard version and variant bits.
Evidence reads now accept the canonical PostgreSQL UUID format.
Transfer validation is unchanged.

The [original 20 measurements](data/exact.jsonl) include the first lookup at 245.42 ms.
The nearest-rank median was 79.47 ms and p95 was 87.14 ms.
The timer covers one call to search on an open local PostgreSQL 17 connection.
It excludes the fixture size check, later citation read, transport and any answer generation.
Other local tests shared the machine.
The corpus is synthetic and short, and the identifiers are unique.
These measurements do not predict latency for common terms, long messages or unrestricted scans without the optional index.
There is no matched competitor timing here.

## Why two branches

The existing trigram index covers only the first 2,000 characters.
A match can start before that boundary and end after it.
Use that index for quotes no larger than 2,000 bytes and check longer quotes in full.
UTF-8 byte length can overestimate character count, so some short multibyte passages take the long path.
Both branches check the original substring and apply the same visibility and role rules before pagination.

Using a single OR predicate on the fixture led PostgreSQL to plan a primary key scan for a rare identifier.
Separate branches let it plan bitmap scans of the trigram index and a partial index containing only IDs of possibly long messages.
The partial index took about 3 seconds to build in the disposable database.
It occupied 8 KiB because none of these synthetic messages exceeded the cutoff.
The integration test covers long messages, cross-boundary hits, escaped wildcards and identical results before and after creating the index.
A real archive with many long messages will have different build and query costs.
Building the index takes a write-blocking table lock.
Schedule an appropriate maintenance window for large archives.

## Reproduction

Use the [isolated database](README.md#how-to-run-it) with the ten-million-passage fixture in its brain_dev schema.
Point both database variables at that disposable database for the optional migration.
The benchmark accepts a local socket directory and port and runs a read-only transaction.
The caller supplies a fresh query each time.

```sh
BRAIN_SCHEMA=brain_dev DATABASE_URL="$DATABASE_URL_DEV" npm run search:exact-index
node experiments/memory-bench/exact.mjs "$socket" "$port" > "$dir/exact.jsonl"
```

The [agent workflow](../../docs/tbrain.md#find-exact-wording-and-follow-its-source) covers iterative search and browsing.

## Serial IDs in v0.125.1

For an unfiltered exact query of at least three ASCII letters followed by at least six digits, a very common prefix can dominate the trigram index scan.
In a local plan for `item3812361`, the complete pattern touched 8,883 index buffers.
Testing just the digits cut that to 558, but one repeated-digit lookup went from 104 to 1,463 ms.
The chosen pattern keeps the final two letters and every digit so both trigrams crossing the boundary remain available.
It can admit extra candidates, but every result must contain the complete original query in the supplied case.

The database checks up to 64 rows before choosing a pattern.
At least four visible short quotes must contain the prefix and none may contain the suffix.
Separate SQL branches let PostgreSQL plan against constant patterns and execute just one short-quote branch.
A single computed pattern in a trial led to a scan that we cancelled after 18 seconds.
The sample can misrepresent a clustered archive, so the speedup depends on the data.
Searches restricted by date, role, episode or source keep the original plan.

### Timings on ten million short passages

[Forty paired trials](data/serial-lookup.jsonl) used 20 new identifiers, two opposite execution orders per identifier and one local read-only PostgreSQL 17 snapshot with the optional long-quote index.
Both versions ran the same three steps on an open connection, with no result cache or reset of database and OS caches.
Both retrieved a unique ID, found a second ID in the same episode and opened the second citation.
The script compared both complete pages and the evidence read for equality.
All 40 matched and the full path was faster in every pair.

| Local milliseconds | v0.125.0 median | v0.125.1 median | v0.125.0 p95 | v0.125.1 p95 |
| --- | ---: | ---: | ---: | ---: |
| First search | 64.08 | 8.41 | 73.33 | 16.80 |
| Scoped follow-up | 0.84 | 0.80 | 1.57 | 1.54 |
| Citation read | 0.41 | 0.38 | 0.52 | 0.48 |
| All three | 65.28 | 9.52 | 75.10 | 18.85 |

Nearest-rank median speedup was 6.86x end to end.
Order mattered, with a candidate p95 of 18.86 ms when run first and 10.35 ms when run second.
A [separate replay of the original 20 identifiers](data/exact-serial.jsonl) verified every citation but saw a higher first-search median of 15.51 ms, p95 of 24.86 ms and maximum of 61.74 ms.
These samples exclude network, model and answer time.

A counterexample used one `Item1111111` at row 19123 and 99,999 `System1111111` strings followed by a space and the row number.
With a trigram index, an unguarded suffix scan filtered out 99,999 rows.
The guarded plan skipped that scan and used the full pattern.
In 20 alternating paired searches of this disposable fixture, median latency still rose from 0.71 to 0.84 ms and p95 from 1.09 to 1.11 ms.
The sample adds work even when it declines the shortcut.

The [Agent Memory Bench logs](https://github.com/hamza-dev-tech/agent-memory-bench/blob/9be9d650a3ff853944bfc5b9e35ecd7b41e39e91/results/run-2026-09-23/probes.jsonl) rechecked on 2026-12-17 reproduced all six [baseline records](probes.md).
Those 120 natural-language questions use a different corpus and protocol.
The synthetic identifier results earn no competitor credit.

Use a checkout of `be9db0b` with dependencies installed as the control and the same disposable socket as above.

```sh
node experiments/memory-bench/episode-scope.mjs "$socket" "$port" "$control" --both-scoped > "$dir/serial-lookup.jsonl"
node experiments/memory-bench/exact.mjs "$socket" "$port" > "$dir/exact-serial.jsonl"
```

## Standalone package

We repeated the check with the [standalone CLI and MCP distribution](../../docs/tbrain.md#standalone-cli-and-mcp-without-local-models) from v0.122.0.
The extracted archive was installed offline using npm ci with install scripts disabled.
Transformers, ONNX Runtime, Next.js and React did not resolve from the package.
We copied just the exact benchmark script to the same relative path under that installation and ran the command above with a separate home directory.

The [standalone replay](data/exact-standalone.jsonl) found all 20 identifiers and verified all 20 citations on the same ten-million-passage database.
The nearest-rank median was 77.84 ms, p95 was 84.94 ms and the slowest query took 248.33 ms.
The runs were separate and reused the same data, so the differences do not establish a speedup.
