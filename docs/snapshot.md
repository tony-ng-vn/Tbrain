# Archived offline snapshot experiment

The standalone JSON-lines CLI, its draft overlay, local search, paths and benchmarks are preserved at [73dfc17](https://github.com/tony-ng-vn/Tbrain/tree/73dfc17/crates/tbrain-core).
The browser, MCP servers and archive readers never used this process.
The optional PostgreSQL worker experiments are archived at [100fd3a](https://github.com/tony-ng-vn/Tbrain/tree/100fd3a/crates/tbrain-graph).
Only the offline ranking comparison remains in active use.

To run the experiment, extract that revision into a new directory.
Use only an authorized snapshot.

```sh
mkdir tbrain-snapshot-archive
git archive 73dfc17 | tar -x -C tbrain-snapshot-archive
cd tbrain-snapshot-archive
cargo test --locked -p tbrain-core
```

Follow the usage and revision protocol in the extracted `docs/snapshot.md`.
The caller must verify permissions and reload the complete snapshot whenever its source revision changes.
