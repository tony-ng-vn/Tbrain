# Synthetic ranking replay

Set DATABASE_URL_DEV to an isolated loopback Postgres instance with pgvector.
Each test uses a disposable database.
Run these commands from the repository root.

```sh
cargo build --locked --release --example rank-shadow
TBRAIN_RANK_SHADOW=1 node --test --test-concurrency=1 \
  tests/agent-ranking.test.mjs tests/agent-counterevidence.test.mjs \
  tests/agent-recall-scope.test.mjs tests/agent-evidence-provenance.test.mjs
```

Node supplies both the result and the comparison target.
The fixture hook runs for a supplied brain_dev client inside the Node test runner.
Each file replays its admitted rows in memory through an offline Rust example.
Rust shares the Postgres filters, fused scores, date and title signals, embedding similarities and eligible links from Node.
It independently selects duplicate observations, orders candidates, retains corrections and contradictions, and determines answer state.

The comparison fails on any difference in candidate IDs, result order, state, incomplete checks, correction pointers or source provenance.
Only aggregate mismatch counts and p95 ranking time in microseconds are logged for the comparison.
Queries, passage text, titles, edge explanations and embedding vectors stay out of the replay.
The timers exclude database calls, embedding inference, process startup and replay I/O.
Node also prepares ranking features and attaches visible edges during its timed section.
Measure caller latency separately before considering a runtime switch.
