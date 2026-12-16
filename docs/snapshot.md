# Local snapshot search

Use this optional Rust tool to explore a graph in memory without sending queries to a service.
The existing app, CLI and MCP servers run independently.
A snapshot contains only approved nodes and their stated connections.
It has no archive evidence, embeddings, reminder history or authorization metadata.
It is neither a backup nor a replacement for normal recall.
Only supply a trusted local copy of the graph.

## Try a small example

Build with Rust 1.85 or later from the repository root.

```sh
cargo build --locked --release --bin tbrain-snapshot
target/release/tbrain-snapshot <<'END'
{"nodes":[{"id":"a","type":"story","title":"Festival","raw":" first ","body":"Lantern trip"},{"id":"b","type":"place","title":"Pier","raw":"pier","body":"Harbor"}],"edges":[{"id":"e","source":"a","target":"b","why":"The festival moved to the pier."}]}
{"op":"search","q":"festval","mode":"fuzzy"}
{"op":"search","q":"har","mode":"prefix","kind":"place","limit":5}
{"op":"neighbors","id":"b"}
{"op":"path","from":"b","to":"a","hops":3}
{"op":"preview","id":"a","body":"Draft only"}
{"op":"search","q":"draft","preview":true}
{"op":"discard","id":"a"}
{"op":"node","id":"a"}
END
```

For an existing local app, pipe the compact JSON returned by GET /api/graph as the first line.
The following example assumes the app runs on loopback port 3010.
The terminal and its scrollback can contain private titles, reasons and text.
Use a private terminal and close the session with Ctrl-D.

```sh
{ curl -fsS http://127.0.0.1:3010/api/graph && printf '\n' && cat; } | target/release/tbrain-snapshot
```

Wait for the ready response and enter one JSON command per line.
Restart with a fresh snapshot to see changes made in the app.
The process holds the entire graph and indexes in memory and accepts trusted local input only.
It has no database connection or save operation.
An invalid snapshot stops startup.
Invalid commands return a generic error without echoing input.

## Semantics

- Search intersects distinct case-folded, accent-insensitive terms, including Vietnamese D with stroke.
  Exact mode matches complete tokens.
  Prefix mode expands each term.
  Fuzzy mode allows one insertion, deletion, substitution or adjacent swap per query token of 4 to 24 characters.
  Other token lengths require a full match.
- A full title match with accents preserved gets priority.
  Token scores favor titles, readable text, raw text and edge reasons in that order for equal match quality.
  Both endpoints can match a reason.
  Snapshot order breaks ties.
  Results default to 10 and the maximum is 100.
  Queries over 4096 bytes fail and queries outside 1 to 64 distinct tokens yield no hits.
- Neighbors include incoming and outgoing edges, preserving their orientation and original reasons.
  A path is a shortest chain through either direction within the hop limit.
  A missing chain returns null and a node connected to itself by zero steps returns an empty list.
  Traversal never creates an edge or infers a new reason.
- Preview indexes only the words of an unsaved readable draft for one node.
  Drafts affect only searches with the preview flag.
  Such searches replace the approved body in the index view while preserving matches on original raw text.
  A hit with a draft is flagged.
  Node reads always return the approved snapshot.
  Discard or process exit clears the draft.

## Measure

```sh
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
cargo run --locked --release --example measure -- 50000
```

The example generates short synthetic stories with four outgoing edges each.
It checks the expected first result, degree and shortest path on 1000 queries before measuring.
Reported graph and search construction exclude fixture generation.
Warm timings exclude process startup, JSON, database access, network and rendering.
The common term measures a precomputed unfiltered top ten.
Frequent terms cost additional memory and build time to keep up to 100 leaders per term with at least 1024 matches.
Filtered searches, spelling variants, prefix searches and previews use the full matching lists.
Very broad prefixes, hubs and long stories can cost substantially more than this example.
