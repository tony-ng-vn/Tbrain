# Retired local-model benchmarks

These are historical results from before v0.124.0.
Use the [active benchmark ledger](../../experiments/memory-bench/README.md) for current targets, primary sources and model-free replays.
Never count archived Tbrain scores toward a current release.

| Benchmark | Reports | Original data |
| --- | --- | --- |
| Memory retrieval | [Overview](memory-bench/reports/README.md), [sources](memory-bench/reports/sources.md), [agent probes](memory-bench/reports/public-benchmarks/probes.md) | [Question rankings and timing samples](memory-bench/results) |
| Recall and indexing | [Design](recall-bench/reports/DESIGN.md), [procedure](recall-bench/reports/README.md), [evidence guide](recall-bench/reports/evidence.md) | [Baseline, build strategy, iterations, quality and smoke runs](recall-bench/results) |
| Polygres recall | [Lab and original revision](polygres-recall-lab/reports/README.md) | [Historical interactive playbook](polygres-recall-lab/reports/fuzzy-brain-recall-playbook.html) |
| Product checks | [Indexing and recall studies](research/reports) | The measurements are in the reports. |

## Memory experiments

Reports and results use matching topic folders.
Some reports compare several experiments and link to results in more than one folder.

| Topic | Reports | Raw results |
| --- | --- | --- |
| Public benchmarks | [2 files](memory-bench/reports/public-benchmarks/) | [8 files](memory-bench/results/public-benchmarks/) |
| Runtime | [16 files](memory-bench/reports/runtime/) | [29 files](memory-bench/results/runtime/) |
| Personal history | [13 files](memory-bench/reports/personal-history/) | [18 files](memory-bench/results/personal-history/) |
| Passages | [17 files](memory-bench/reports/passages/) | [29 files](memory-bench/results/passages/) |
| Conversation ranking | [15 files](memory-bench/reports/conversation-ranking/) | [50 files](memory-bench/results/conversation-ranking/) |

## Trace a result

The [last tree before removal](https://github.com/tony-ng-vn/Tbrain/tree/c045af9a43b1f45310a33f67d4e4ca4922402436) preserves the drivers, dependencies and original file paths.
Use the revision and inputs specified by each report when reproducing a particular experiment.
The final tree is a recovery point and spans many earlier experiments.
Run historical commands only in a separate checkout with a disposable database and public or synthetic inputs.

Memory results retain their filenames from `experiments/memory-bench/data/`.
Recall results retain the directory structure from `experiments/recall-bench/evidence/`.
Mixed comparisons remain whole here.
Only the public labels and reported rankings from those files belong in active scoring.
Verify every original data file from this directory with `shasum -a 256 -c SHA256SUMS`.
