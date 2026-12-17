# Exact search on ten million passages

A model-free archive search should be able to find code, a distinctive spelling or a literal phrase, then open the cited original.
On the [synthetic scale fixture](../../archive/local-models/memory-bench/reports/runtime/expansion.md), 20 distinct seven-digit item identifiers each returned one passage.
All 20 read instructions reproduced the returned ID and text.
The first attempt found its item but could not open it because the synthetic UUID lacked standard version and variant bits.
Evidence reads now accept the canonical PostgreSQL UUID format.
Transfer validation is unchanged.

The [20 measurements](data/exact.jsonl) include the first lookup at 245.42 ms.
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
The caller supplies a fresh query each time, with local inference calls configured to fail the run.

```sh
BRAIN_SCHEMA=brain_dev DATABASE_URL="$DATABASE_URL_DEV" npm run search:exact-index
node experiments/memory-bench/exact.mjs "$socket" "$port" > "$dir/exact.jsonl"
```

The [agent workflow](../../docs/tbrain.md#find-exact-wording-and-follow-its-source) covers iterative search and browsing.

## Standalone package

We repeated the check with the [standalone CLI and MCP distribution](../../docs/tbrain.md#standalone-cli-and-mcp-without-local-models) from v0.122.0.
The extracted archive was installed offline using npm ci with install scripts disabled.
Transformers, ONNX Runtime, Next.js and React did not resolve from the package.
We copied just the exact benchmark script to the same relative path under that installation and ran the command above with a separate home directory.

The [standalone replay](data/exact-standalone.jsonl) found all 20 identifiers and verified all 20 citations on the same ten-million-passage database.
The nearest-rank median was 77.84 ms, p95 was 84.94 ms and the slowest query took 248.33 ms.
The runs were separate and reused the same data, so the differences do not establish a speedup.
