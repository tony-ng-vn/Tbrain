# September 2026 retrieval and release checks

Local and live verification date: September 10, 2026.
Automated fixtures and ChatGPT write tests used isolated synthetic data in `brain_dev`.
The production migration, source allowlist, private tunnel and private ChatGPT connection are verified below.

## Required checks

Baseline commit 62989ffcde71b6b210df0b483004da7528e30eea passed 477 of 479 tests, with two existing optional corpus tests skipped.
Baseline lint and type checking passed; lint had six existing warnings in the recall benchmark files.

The integrated required suite passed 564 of 567 tests, with zero failures and three skips, in 42.50 seconds.
The skips were the two existing optional corpus tests and the explicit backup integration test that needs two empty local restore databases.
The backup integration was run separately and all six backup checks passed.
Lint and type checking passed, with the same six baseline warnings and no new warnings.
The final suite includes the source-list whitespace and shared observation-identity regressions.
The dedicated CI workflow passed on Node 22 with the actual transport against disposable PostgreSQL for code commit 8e07ed9.
The current check results are attached to [PR 37](https://github.com/tony-ng-vn/fuzzy-brain/pull/37).
After the managed-database backup fix, the required suite passed 565 of 568 tests with zero failures and the same three intentional skips.
The final hotfix checks are attached to [PR 38](https://github.com/tony-ng-vn/fuzzy-brain/pull/38).

An earlier development suite failed because retained synthetic archive rows took the embedding sweep's limited batch ahead of its fixtures.
Each new archive integration suite now creates and removes its own local database.
The final shared test database had zero sources, episodes and evidence rows, and no disposable test database remained.
This was an integration defect fixed during development, not a baseline failure.

## Round trip and measured latency

Environment: macOS Mac16,8, Node 26.6.0, PostgreSQL 17.11 and pgvector 0.8.6 on localhost port 55439.
The table measurements describe a small synthetic corpus on a local machine, not remote or production latency.

| Operation | Measured elapsed time |
| --- | --- |
| First capture through the real stdio server and controlled CLI | 112.27 ms |
| Older-history lexical search through stdio | 3.60 ms |
| Median of 100 real transport replays | 103.67 ms |
| Maximum of those 100 replays | 110.20 ms |
| Direct transaction capture | 6.75 ms |
| Direct lexical search before embedding | 1.02 ms |

The ChatGPT user interface reported about 7 seconds for the successful synthetic archive call and about 13 seconds for search plus exact readback in a fresh conversation.
Those are observed end-to-end client durations, not server-only benchmarks.

The transport test terminates the first server process and verifies the same receipt, source messages and reflection through a fresh server process.
One hundred deliveries preserve one record and its evidence rows.
Five concurrent deliveries also commit one identity.
A conflicting payload under that identity fails and leaves the earlier source intact.
Source and receipt writes roll back together when an evidence insert fails, and the same transfer can then be retried.
