# Historical Tbrain release evidence

The tunnel described here is retired.
Use [hosted access](tbrain.md#hosted-access) for current setup and verification.

Local and live verification date: September 10, 2026.
Automated fixtures and ChatGPT write tests used isolated synthetic data in `brain_dev`.
The production migration, source allowlist, private tunnel and private ChatGPT connection are verified below.

See [the original release checks and timings](../archive/local-models/research/reports/release-verification.md) for this historical release.
Use [the current search benchmarks](../experiments/memory-bench/README.md) when evaluating a new build.

## Backup proof

The final feature-schema backup restored to a separate empty local database.
Exact row JSON matched across all nine tables and 306 synthetic rows.
This includes 49 capture records and receipts, 94 message references, 49 episodes, 94 evidence rows and 20 sources.
All five source-protection trigger definitions also matched.

The private verification file has SHA256 `095b8d06f5e84cca420656aeb0a1d4983187d151c3b247eb4185038906fa6acf`.
Private backup archives and raw test logs remain outside this public repository.
This proof validates snapshot restoration of the implemented schema; it is not a backup of the real brain.

A fresh post-migration production backup was created with mode 0600.
It is 291,032,363 bytes and has SHA256 `2c7f73e7f7753f7e51a716b050a0f96a8d0320d23e7b469e57c62f12fff8b01a`.
`pg_restore --list` read all 442 archive entries.

The unmodified full restore correctly stopped on a local machine that does not have the managed `graph`, `pgcontext` and `pgcontext_pgvector` extension binaries.
A second empty loopback database restored the complete public application schema and data while omitting those managed extension schemas and their eight graph synchronization triggers.
The restored copy matched production across all nine public table row counts, all primary keys and all 21 text columns.
The comparison covered 51,603 rows without printing source text.
Full disaster recovery still requires a PostgreSQL target with the same managed extension binaries as production.

## Distinct scenario coverage

These are named scenarios exercised by the executable tests, not repeated deliveries counted as different scenarios.

| Scenario | Executable evidence |
| --- | --- |
| Ordinary authorized daily capture | tbrain-cli, tbrain-stdio-roundtrip |
| Offline preparation without database access | tbrain-cli |
| Missing explicit import authorization | tbrain-cli |
| Server defaults to read-only | tbrain-mcp |
| Wrong source identity rejected before database access | tbrain-mcp, tbrain-stdio-roundtrip |
| Capture flag and source allowlist are separate requirements | tbrain-mcp |
| Runtime consent cannot be supplied inside a packet | tbrain-mcp |
| Whitespace in source configuration is consistent across clients | tbrain-cli |
| Missing storage is reported as unavailable | tbrain-cli, tbrain-stdio-roundtrip |
| Failed lookup differs from an empty search | tbrain-store |
| Fresh process reads the committed receipt | tbrain-cli, tbrain-stdio-roundtrip |
| A direct storage replay returns the original receipt and leaves one record | tbrain-store |
| One hundred real transport retries preserve one record, one episode and the same evidence IDs | tbrain-stdio-roundtrip |
| Concurrent deliveries commit one logical identity | tbrain-stdio-roundtrip |
| Same identity with changed source content is a conflict | tbrain-store, tbrain-stdio-roundtrip |
| Failure after an episode insert rolls back the entire capture | tbrain-store |
| Retry after storage failure can commit | tbrain-store |
| A source from 1998 is searchable without a date default | tbrain-store, tbrain-stdio-roundtrip |
| One query retrieves separately recorded days | tbrain-store |
| Explicit date constraints narrow retrieval | tbrain-store |
| Unknown message timestamps remain null | tbrain-transfer, tbrain-store, recall-archive-provenance |
| Search works without embeddings | tbrain-store, recall-archive-provenance |
| Long source text and message pages have explicit continuation | tbrain-store |
| Partial model assembly stays partial | tbrain-transfer |
| Model assembly cannot claim a complete source export | tbrain-transfer, tbrain-mcp |
| Supplied source-export whitespace survives | tbrain-transfer, tbrain-store |
| Missing original bytes cannot be invented by a model packet | tbrain-transfer |
| Assistant reflection remains provisional and separate | tbrain-store, tbrain-stdio-roundtrip |
| A reflection cannot impersonate a confirmed user conclusion | tbrain-transfer |
| Archive capture creates no approved nodes or edges | tbrain-store |
| Prompt injection remains inert source text | tbrain-transfer |
| Corrected source keeps the earlier revision visible | tbrain-store, recall-archive-provenance |
| A new revision requires structural lineage | tbrain-store |
| An unknown parent receipt is rejected | tbrain-store |
| Repeated revisions share one observation group | recall-archive-provenance |
| Paraphrases retain fidelity through legacy recall | recall-archive-provenance |
| Metadata failure does not invent speaker or fidelity | recall-archive-provenance |
| Source exclusions apply to reflections and metadata | tbrain-store |
| Quotes and line breaks cannot bypass exclusions | tbrain-store |
| Sensitive redactions report reasons without removed values | tbrain-transfer |
| Redaction cannot silently change source identifiers | tbrain-transfer |
| A sanitized export replays without restoring secret values | tbrain-store |
| Source and receipt mutation fail at the database boundary | tbrain-store |
| Duplicate message IDs and invalid roles are rejected | tbrain-transfer |
| Invalid dates, reversed ranges and missing reflection references fail | tbrain-transfer |
| Child-process input is delivered exactly and closed | run-json |
| Child timeout, broken pipe and malformed output fail safely | run-json |
| Errors omit private child output and database details | run-json, tbrain-mcp |
| Backup files are private, exclusive and outside the repository | tbrain-backup |
| Failed backup removes its incomplete output | tbrain-backup |
| Restore rejects remote or nonempty targets | tbrain-backup |
| Exact text and extension data survive restore | tbrain-backup |
| Test setup rejects remote and redirected database targets | tbrain-store |

All test file names above have `.test.mjs` extensions under tests/.
The suite accepted no tested unauthorized capture, silent source replacement or automatic ratification.
This is evidence about the exercised cases, not proof against every possible failure.

## Account and release boundaries

Developer mode is enabled.
The private Tbrain app is connected through an OpenAI Secure MCP Tunnel associated with the selected ChatGPT workspace.
Its restricted runtime key grants Tunnels Read and Use, and the secret is stored outside the repository in a mode-0600 file.
The app discovered `archive_day`, `read_archive`, `read_receipt`, `read_source`, `recall`, `search_archive`, `status` and `transfer_format`.

The first invalid synthetic transfer was rejected because model-assembled material cannot claim a complete source export with original bytes.
The corrected source-export transfer committed in `brain_dev` with receipt `44e503a3-3c17-4450-bec0-fcbeec01fc06`.
A fresh ChatGPT conversation retrieved the exact synthetic passage and the same receipt with speaker `Tony`, fidelity `verbatim` and coverage `source_export`.
The daemon then switched to production, where ChatGPT reported storage ready, capture guarded by runtime authorization and one allowed source, transcript access limited to supplied material, and automations disabled.
Production had zero archive records before and after the synthetic test.

The local path depends on this Mac being awake and able to reach the database.
No paid or always-on host has been provisioned.

External automated review was unavailable: one reviewer reported a quota limit, while another skipped automatic review under its repository policy.
Neither status is counted as substantive review coverage.
