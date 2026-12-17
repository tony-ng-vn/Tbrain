# Tbrain operation and transfer

Tbrain keeps source evidence in the existing PostgreSQL database and keeps assistant reflections separate from approved memories.
The dedicated MCP server uses private stdio.
It can run locally or behind an authorized Secure MCP Tunnel.
It does not start a public web listener, and the existing local web app is not a remote authentication boundary.

## Current capability status

Implemented and verified: file validation, authorized import, source exclusions, atomic receipts, replay/conflict handling, source revision history, bounded source reads, lexical search before embeddings, shared recall provenance, private stdio capture and backup/restore.
The automated tests use synthetic records in isolated local PostgreSQL databases.
The September 10, 2026 release also applied the additive migration to production after a private backup, configured one authorized ChatGPT source, installed the pinned runtime for detected local clients, and connected a private ChatGPT developer-mode app through an OpenAI Secure MCP Tunnel.
The tunnel runtime key is restricted to Tunnels Read and Use.
The managed local daemon is healthy and starts Tbrain through the pinned runtime.

The ChatGPT connection discovered all eight tools.
A synthetic source-export transfer committed to `brain_dev`, and a fresh ChatGPT conversation retrieved the exact passage, receipt ID, source platform, speaker, fidelity and coverage kind.
An invalid model-assembled transfer that claimed complete original bytes failed before commit.
After the test, the daemon switched to production and ChatGPT reported storage ready, private stdio transport, one authorized source and no automations.
Production still contained zero archive records after the synthetic test.

The [current developer-mode guide](https://developers.openai.com/api/docs/guides/developer-mode) describes read/write access.
The [tunnel guide](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) requires a registered tunnel, runtime credentials and the correct workspace association.
This account completed that setup and round trip on September 10, 2026.

## One-time local setup

Use Node 22.18 or later and the existing dependencies from `npm ci`.
Keep `DATABASE_URL`, `BRAIN_SCHEMA`, `TBRAIN_ALLOWED_SOURCE_IDS` and optional `TBRAIN_ALLOW_CAPTURE` in the private `.env.local` beside package.json or in the process environment.
Never paste credentials into a conversation or commit them.
Protect that file with mode 0600.
No new model API subscription is required for capture or lexical search.

The existing database schema must already exist.
For a disposable local database only, `node scripts/migrate.mjs` initializes it.
That older command also applies historical changes to public; do not use it as a production capture migration shortcut.
The separate capture migration adds two tables, indexes and source-protection triggers:

```sh
BRAIN_SCHEMA=brain_dev node scripts/tbrain-migrate.mjs
```

Production requires explicit approval of this exact migration:

```sh
BRAIN_SCHEMA=public node scripts/tbrain-migrate.mjs --authorize-production
```

The production command rehearses in brain_dev first.
It does not copy development records into production.
This installation ran that command against the real brain on September 10, 2026, after creating a private backup.
Other installations still require explicit approval before running it.
A schema-scoped runtime role must have SELECT on the existing source/evidence and brain tables, INSERT on episodes, evidence, archive_records and archive_messages, and no routine UPDATE or DELETE access to source content.
Capture does not need to insert approved nodes, edges or temporal events.
Use the existing trusted database administration process to grant access; a database owner credential is not a public-client credential.

Register a source once through the existing controlled source command, or select an already configured source with the appropriate exclusions:

```sh
node scripts/brain.mjs list-sources
node scripts/brain.mjs add-source < /absolute/private/source-config.json
```

A source-config file can contain `{"kind":"chatgpt_conversation","label":"daily-progress","exclusions":[]}`.
Configure relevant source exclusions before capture, including confidential employer topics or excluded people/threads.
Copy the returned real source UUID into `TBRAIN_ALLOWED_SOURCE_IDS`.
Separate multiple approved source IDs with commas.
An empty list permits no capture.
Do not invent a source ID or create a new source to evade existing exclusions.

## Daily file path

A conversation that cannot write directly produces one JSON file in the transfer format below.
Keep that same file for retries.
The importer calculates fingerprints; the model does not supply hashes.

```sh
node scripts/tbrain.mjs validate /absolute/private/day.json
node scripts/tbrain.mjs import /absolute/private/day.json --authorize
```

Validation reports `prepared` and `saved:false` without database access.
Import requires the source allowlist and the explicit authorization flag.
It returns `committed`, a receipt `id`, an `episode_id`, message evidence IDs and content fingerprints.
An identical retry returns the original receipt with `replayed:true`.
Portable archive imports batch evidence inserts and ordered source associations inside that same transaction.
The 500-message regression fixture uses 11 database calls, compared with 1,009 before batching.
A later batch or association failure rolls back the complete import, including its receipt.
A timeout is ambiguous until retry or readback resolves it.
Reusing the same source identity and revision for different content fails with `conflict`.

Use the returned receipt ID in a fresh process or another authorized client:

```sh
node scripts/tbrain.mjs verify RECEIPT_ID
node scripts/tbrain.mjs read RECEIPT_ID
node scripts/tbrain.mjs source RECEIPT_ID 0 8000
node scripts/tbrain.mjs search 'distinctive words from the day'
```

`verify` compares stored source fingerprints and all evidence messages, rather than merely testing the connection.
`read` returns messages with their speaker, fidelity, coverage and correction history.
`source` returns bounded chunks of provided source text when present, or the explicitly labeled rendering of supplied messages otherwise.
Follow returned continuation offsets for long material.
A receipt describes a committed import; search results describe retrieved evidence.
They do not certify that the source system exported every conversation turn.

## Private MCP path

Start the server from a trusted client configuration with an absolute command path:

```sh
TBRAIN_ALLOW_CAPTURE=1 node /absolute/checkout/scripts/tbrain-mcp.mjs
```

The server reads private configuration from that checkout's `.env.local`.
The source allowlist still applies when capture is enabled.
Omit `TBRAIN_ALLOW_CAPTURE=1` for a read-only connection.
The read-only connection still exposes `transfer_format`, so the client can prepare a compatible file.
Use `status` to inspect storage readiness, configured source IDs and whether the write tool is enabled.
Before `archive_day`, call `transfer_format` and copy one of its returned `authorized_source_ids` into `source_id`.
Source authorization and revision checks recognize uppercase and lowercase spellings of the same UUID.
The configured list shows one lowercase spelling for each source.
Tbrain preserves the supplied transfer rather than changing its saved identifiers or retry hashes.
Reuse the exact packet for a retry, including its metadata.
Keep the conversation identity in `source_key` and `source.conversation_id`; never invent a source ID.

The tools are `recall`, `get_node`, `search_archive`, `read_evidence`, `read_archive`, `read_source`, `read_receipt`, `prepare_capture`, `validate_transfer`, `transfer_format`, `status`, and, when enabled, `archive_day`.
Ranked `recall` accepts optional layer, source, role, and explicit timestamp filters on both memory servers.
The [memory guide](agents/memory-tools.md) explains their date semantics and effective scope.
Use `prepare_capture` for a partial packet assembled from supplied messages, or `validate_transfer` to check a full transfer without database access.
Both return `saved:false` and do not grant permission to capture.
The preparation tool defaults unknown metadata to null and requires an explicit source selection when several sources are configured.
Use the full transfer format for source exports and explicit omissions.
The write tool is correctly declared as a write.
It cannot create approved memories, semantic edges or commitments.
The old `scripts/fuzzy-brain-mcp.mjs`, package name, installed identities and `~/.fuzzy-brain` launchers remain compatible.
Those launchers use a pinned runtime.
A new checkout alone does not update an already installed client.
To roll back CLI startup changes, revert the startup commit through the regular release process and refresh the pinned runtime from the restored main branch.
The same launcher and command arguments work on both releases.
Check offline help, then read a known disposable receipt before resuming writes.
Do not point an existing production launcher at an unfinished development branch.
After a release reaches `main`, run `npm run agents:install` once.
The installer refreshes the pinned runtime and registers `tbrain` with each detected local MCP client.
Existing legacy entries remain available during migration.
The stable stdio command for a tunnel or another private client is `~/.fuzzy-brain/bin/brain-run tbrain-mcp.mjs`.
This installation completed that step for Codex, Claude Code, Cursor, Gemini and Claude Desktop.

For a new ChatGPT installation, create an authorized Secure MCP Tunnel and associate it with the actual ChatGPT workspace.
Use the official tunnel-client setup command for the installed version, with the private stdio command above as the target.
Keep its control-plane credential outside prompts and source control.
Then create the private ChatGPT connection and inspect the discovered tools.
Use a development-schema connection and synthetic transfer for the first write/readback test.
If the account exposes reads only, preserve that boundary and use the daily file path.
Do not rename writes as reads.

A tunnel still needs a running process and database access.
The verified managed local runtime depends on this Mac being awake and starts from the `tbrain` tunnel-client profile.
Inspect it with `tunnel-client runtimes status tbrain --json` and `tunnel-client doctor --profile tbrain --explain`.
An always-available runtime needs a separately approved host and operating budget; this release makes no such deployment claim.
Stop the runtime or remove the tunnel/workspace association to revoke remote access, and revoke its runtime credential through the provider's credential controls.

## Transfer format

The authoritative machine schema is `transferSchema` in scripts/lib/tbrain-transfer.mjs, also returned by `transfer_format` in both read-only and capture modes.
The file is one JSON object with these fields:

| Field | Meaning |
| --- | --- |
| `format` | Exactly `tbrain.transfer.v1`. |
| `source_id` | Real configured source UUID, authorized by the importer. |
| `source_key` | Stable logical conversation identity reused across deliveries and revisions. |
| `revision` | Stable identity for this supplied snapshot, reused on retry. |
| `source` | Platform, known conversation ID or null, title or null, project or null. |
| `coverage` | Source export or model assembly, completeness, known date bounds, limitations and omissions. |
| `messages` | Ordered messages with known ID or null, role, speaker or null, exact supplied text, known time or null, and fidelity. |
| `reflection` | Null, or a separate assistant-authored provisional note with source message ordinals. |
| `relation` | Null for the first snapshot; otherwise the prior receipt ID, relation kind and explanation. |
| `original` | Optional genuinely provided UTF-8 source text and media type, only for source-export coverage. |

A model assembly must disclose limitations and cannot claim complete coverage.
Allowed message roles are user, assistant, system, tool, other and unknown.
Fidelity is verbatim, paraphrase or unknown, and is always a claim about the supplied material rather than independent proof.
Use null for unknown source IDs and event timestamps.
Import time is separate and generated by the store.
A date bound does not assign that date to otherwise undated messages.

The transfer is limited to 4 MiB, 2,000 messages and 200,000 characters per message.
These limits bound validation and requests; they do not impose a historical search window.
Preserve exact text including whitespace when genuinely available.
The retained original text preserves supplied UTF-8 text; arbitrary binary attachments are not supported by this format.
Do not embed a fabricated transcript in `original`.
If supplied original export text and message selections have not been mechanically reconciled, say so in coverage limitations.

The deterministic sensitive-pattern filter preserves the existing SSN and Luhn-valid card redaction rules.
The receipt records redaction paths and reasons, not removed values.
This filter does not detect every secret or confidential passage; source exclusions and authorized selection remain necessary.
Exclusions reject the entire packet before any source record is committed.
Omissions in a partial handoff are explicit source claims with a reason and known count or null.

Corrections and later exports append a new revision with `relation.kind` equal to `correction`, `supplements` or `source_export` and the previous receipt ID.
A source_key may be assigned locally when the platform identity is unknown; it is a transfer identity, never a fabricated platform message or conversation ID.
Keep the same source_key even if a later export supplies previously unknown platform IDs.
The prior revision remains inspectable and retrieval identifies related revisions as one observation group.
Cross-platform material with unknown shared identity is not automatically deduplicated or treated as corroboration.

## Backups and recovery

The old `brain.mjs dump` contains the approved graph, talks and temporal events only.
Use the full backup command for evidence and capture receipts:

```sh
node scripts/tbrain-backup.mjs backup --output /absolute/private/tbrain.dump
```

It captures every table in BRAIN_SCHEMA, public by default, and required extensions through pg_dump custom format.
It creates a new file with mode 0600 outside the repository and never overwrites an existing backup.
The archive contains personal data and belongs in private storage.
Use PostgreSQL 17 or later client tools compatible with the server, with the required extensions installed for restore.

The automated restore path accepts only an explicitly named, empty loopback database whose name starts with `tbrain_restore_`:

```sh
TBRAIN_RESTORE_DATABASE_URL=postgresql://USER@127.0.0.1:PORT/tbrain_restore_CHECK \
  node scripts/tbrain-backup.mjs restore --input /absolute/private/tbrain.dump
```

It restores in one transaction without destructive cleanup, original ownership or access grants.
Restore only trusted backups because database archives contain executable schema definitions.
Production restoration requires a separate explicitly authorized operator procedure.
After restoring, run `verify` on a known receipt and inspect its original source from a fresh client.

## Verification and operating boundary

Run `npm run test:tbrain` with DATABASE_URL_DEV pointing to an isolated local PostgreSQL instance with pgvector installed.
Run the repository's required `npm test`, `npm run lint` and `npm run typecheck` before release.
The dedicated CI workflow provisions a disposable PostgreSQL instance and exercises the actual CLI and stdio boundaries.
See docs/tbrain-verification.md for measured results and scenario coverage.

The production migration, source allowlist, private tunnel, restricted runtime key and private ChatGPT connection are complete.
The synthetic ChatGPT capture and fresh-conversation retrieval ran only against `brain_dev`.
Each future archive still requires an explicit authorized request such as a close-of-day review and may include only material actually supplied to the client.
The current ChatGPT permission flow asked for the synthetic write and received one-time permission.
No reminders, paid-host commitment, public personal-data endpoint or synthetic production record is part of this release.

## Operation tracing

Memory calls and portable commands retain private operational records outside the memory database.
Agents can inspect failures and report expected evidence without adding personal memories.
See [the operation trace guide](agents/operation-traces.md) for the five diagnostic tools, local storage, and recovery behavior.

## Search indexing

A committed source can still be waiting for semantic indexing.
Both memory connections expose `index_status` for the whole brain, one source, or one receipt.
See [Checking search indexing](agents/search-indexing.md) for exact-source fallbacks and bounded local repairs.

## Finding conversations

By default, `search_archive` and the portable `search` command use PostgreSQL web-search syntax.
For a question with clues spread across messages, pass `mode: "episodes"` or use the CLI.

```sh
node scripts/tbrain.mjs search "Which clay did I use with the blue glaze?" --mode episodes --limit 5
```

This mode takes up to 24 distinct words after filtering common English words and words over 64 characters.
It treats terms as alternatives and ignores Boolean, exclusion and phrase syntax.
Use literal mode when those operators matter.
It filters by source, time and role before rescoring up to 512 matching passages.
It favors rare terms, user messages and clues that occur together.
By default it returns one original passage per episode and the usual `read_evidence` instructions.
Read the surrounding messages to confirm an answer.
Two episodes may represent different revisions or parts of the same conversation.
A broad query can still rank many rows before the cutoff and a single long conversation can fill the candidate pool.

### Standalone CLI and MCP without local models

Use a clean Git checkout and a new directory outside the repository.
The packaging command needs Node, npm and Git.
It copies an explicit list of tracked runtime files from the working tree and prunes a copy of the repository lock offline with install scripts disabled.
It creates a private package manifest and refuses to overwrite an existing directory.
Review local code changes before building.
It does not copy credentials, configuration files, stored records, weights or the web application.

```sh
node scripts/package-archive.mjs /path/to/new-directory
cd /path/to/new-directory
npm ci --ignore-scripts
node scripts/tbrain.mjs search --help
```

Configure the existing PostgreSQL database and permissions in the launching environment using the same rules as the full server.
Start the stdio server with `node scripts/tbrain-mcp.mjs` from the new directory.
Keep secrets out of the distribution.
The database still needs its existing migrations and pgvector extension.
Use the full checkout for setup and migrations.
The package is for the portable CLI and Tbrain stdio server only.

The four direct dependencies are the MCP SDK, pg, Zod and chrono-node.
The standalone files and lock omit the embedding engine, reranker, worker code and inference dependencies.
Index status still reads the configuration needed to describe existing stored vectors.
The full checkout retains the original semantic modes and index maintenance tools.
Both entry points offer literal, exact and episode searches.
Recall uses text without requesting a query embedding.
Capture and memory writes still require their original permissions.

A clean local install on 2026-12-17 installed 110 packages and used 37 MiB for node_modules.
This includes neither the database nor Node.
A synthetic CLI and MCP test searched an exact identifier, read adjacent evidence and refined by speaker, source and episode.
A separate stdio test exercised authorized capture, retries, receipt readback and node recall.
Neither test required a model download.
To repeat them against disposable local databases, set `DATABASE_URL_DEV` and run the following from the standalone directory with `repo` set to the absolute checkout path and test dependencies installed in that checkout.

```sh
node --test --test-name-pattern='model-free CLI|MCP discovery and exact reads' "$repo/tests/tbrain-startup.test.mjs"
node --test "$repo/tests/tbrain-stdio-roundtrip.test.mjs"
```

### Find exact wording and follow its source

Start with `search_archive` when a person supplies an identifier, quotation or a few distinctive words.
The default `literal` mode uses PostgreSQL web search, which can treat punctuation and words such as OR as operators.
Choose `exact` for a case-sensitive substring within one retained passage.
For natural questions use `episodes`, with `per_episode` up to five in the standalone package when several messages may matter.
An empty first keyword page suggests these options and leaves the next query to the caller.
It trims the outer whitespace of the query but preserves internal spacing, case and punctuation.
Neither mode nor `episodes` requires local inference, a vector index populated with embeddings or a reranker.

1. Search for a phrase such as `A++ OR C# %_` with `mode: "exact"` and a small limit.
2. Call the hit's `read_evidence` instruction, preserving the supplied text offset and limit.
   Set `context` from zero to three to inspect nearby messages in source order.
   A redacted or sender-deleted passage ends that side of the context.
   A citation to a withdrawn passage returns `not_found`.
3. Take another distinctive term from the original and run a new search, narrowing with `source_id`, `role`, `from` or `until` as needed.
   Pass the hit's `episode_id` to restrict a literal, exact or episodes query to that episode.
   A source filter still applies and a mismatched pair yields no hits.
   Remove the episode filter to check for corrections and other conversations.
   Search and recall omit sender-deleted passages and redaction markers.
   Search filters select the matched passage.
   A separate context read can include other roles and dates.
   Keep `context: 0` when only the filtered passage is needed.
4. Continue each query with its own `next_offset` and unchanged options.
   Exact results use stable ID order within a snapshot.
   A new write between calls can shift offsets.
   Check the original source, revision and speaker before drawing a conclusion.
   A related paraphrase from an optional model search is a separate lead.
   It must never replace a verified quotation.
5. When an authorized correction is needed, append a related revision through the existing transfer workflow.
   Read the new receipt and compare the two sources.
   Finding evidence grants no write permission.

The CLI accepts the same query.

```sh
node scripts/tbrain.mjs search 'A++ OR C# %_' --mode exact --limit 5
node scripts/tbrain.mjs search 'ticket-42' --episode-id "$episode_id" --role assistant
```

A match past the initial 4,000 UTF-16 units moves the excerpt to the first match so the supplied read arguments open the right part of the passage.
The hit's `text_offset` is relative to the original passage.
Use `read_evidence` with an earlier offset for preceding text inside the same message.

The [optional index and synthetic measurements](../experiments/memory-bench/exact.md) describe costs on a large archive.
Exact mode works without that addition.
A rare query can require a large scan on an unindexed installation.
The full application still installs inference packages and uses PostgreSQL with pgvector.
Model-free search does not by itself remove those deployment dependencies.

### Optional index for searches restricted to the user

For large archives with a minority of user messages, a partial PostgreSQL full-text index can reduce the work of broad searches with `role: "user"`.
It covers both portable user messages and older passages marked `tony`.
The reader still checks attribution, role and visibility.
No search flags or thresholds change.
Skip this index if user filtering is rare or most messages already belong to the user.

This is a separate migration.
With `DATABASE_URL` pointing at an initialized test database, rehearse the build and compare representative searches.

```sh
BRAIN_SCHEMA=brain_dev npm run search:user-index
```

The build can block writes to the evidence table until its transaction commits.
It waits up to five seconds to acquire a lock.
Allow disk space for the index and extra work on writes that add or change indexed passages.
The [paired benchmark](../experiments/memory-bench/user-index.md) includes storage cost and workload limits.
Schedule the build during a quiet period if you decide to use it on a live archive.
The production command rehearses the same addition in `brain_dev` first and requires explicit authorization.

```sh
BRAIN_SCHEMA=public npm run search:user-index -- --authorize-production
```

## Choosing the cited message

Episode and hybrid search choose an original passage after ranking conversations.
For example, "Which clay did you suggest?" favors a matching assistant reply, while "Which clay did I suggest?" favors the user.
For personal questions, a number or time reference can help distinguish similar matches.
A phrase like "our previous chat" or "we discussed" lets both speakers compete equally for the keyword citation.
This can change which message appears first within a conversation.
Questions about a personal action or joint decision, such as "Which hotel did we choose in our last chat?", still favor user messages when recognized.
These English cues can be ambiguous.
Use the role filter when the speaker is essential.
The original attribution stays attached and matches found only by vector similarity keep their matching passage.

If the answer needs several messages from one conversation, set `per_episode` in episode or hybrid mode.
For example, this command allows up to three matching passages from any one episode within five total results.

```sh
node scripts/tbrain.mjs search "Which glazes did I try and which one cracked?" --mode episodes --per-episode 3 --limit 5
```

The local CLI and local MCP accept caps from 1 through 12.
Hosted search keeps its maximum of 5.
For a longer local review, request `--per-episode 12` and follow the pages with the same settings.
Each page still has at most 20 results.
With a cap above five, the first 40 candidates under a cap of five take priority before the extra messages compete.
If there were fewer than 40 candidates, extra messages can fill the available space and affect the local reranking.
After position 40 a single conversation can take more slots and displace a match from another conversation.
Extra keyword matches compete for space according to their strength and the episode rank.
With local hybrid search, eligible indexed passages can also compete for extra slots, even when another message in the same episode matches by keyword.
A message found both ways only counts once.
The first citation per episode stays the same.
Check whether each additional match actually supports the answer.
Leave the default of 1 for wider coverage across conversations.
Literal mode does not accept this option.

## Finding paraphrases locally

Use `mode: "hybrid"` in the local MCP or run the following command.

```sh
node scripts/tbrain.mjs search "Who immunized my young dog?" --mode hybrid
```

The local model embeds the question on this machine.
First use can download model weights.
The search sends the vector and search terms to the configured database.
The hosted MCP continues to offer literal and episode search only.
Use episode search if local inference is unavailable.

Hybrid search keeps the best eligible keyword result first and can include a session whose wording differs completely.
It excludes passages marked as sender-deleted or redacted.
By default it combines up to 20 keyword episodes and 20 semantic episodes, returning at most 40 unique episodes across pages.
The default semantic side requires a minimum cosine similarity of 0.45.
When you specify `source_id`, all search modes check whether the source fits within 32 visible episodes and 4,096 visible passages before date and role filters.
For sources within both limits, search matches keywords inside the source and local hybrid search compares all eligible embeddings there before choosing the nearest passages in each conversation.
This prevents closer passages from other sources from displacing a paraphrase.
Larger sources keep the full source filter and use the usual indexed search, as do searches without a source restriction.
In those cases the reader considers up to 200 nearest passages before grouping them by conversation.
The index is approximate and may return fewer passages.
A long conversation can still fill that window.
Filters, repeated episodes and missing embeddings can reduce that count.
A similarity score alone does not show that a statement is true or even relevant.
Check the cited text and surrounding context, especially if no words matched.

For a broad keyword search, PostgreSQL can choose parallel workers when the reader has an idle connection to itself.
For hybrid and blend searches this optimization applies to a database on a Unix socket or loopback address and a query without a source restriction.
The CLI and local MCP use a short read-only transaction to set vector search breadth for that ranking.
Remote hybrid searches keep the single statement to avoid extra network round trips.
Existing transactions retain their own settings.
The [paired measurements](../experiments/memory-bench/scans.md) describe the cost on selective searches and the benefit on common terms.

## Ranking individual messages

When you need several statements from one long conversation, try `mode: "passages"` locally.

```sh
node scripts/tbrain.mjs search "How have my travel plans changed?" --mode passages --limit 10
```

Each message competes for a slot on its own.
One conversation can fill the page.
Use hybrid search with a per-episode cap when you need a range of conversations.
Passages mode rejects `per_episode`.
It accepts `wide=true` only with both `brief=true` and `rerank=true`.
It accepts `rerank=true` only with `brief=true`.

The reader combines up to 512 eligible keyword matches and up to 200 eligible indexed neighbors with cosine similarity of at least 0.4.
A keyword match outside those neighbors gets a baseline of 0.4, including when its message has no embedding.
Matching a larger share of the question adds up to 0.1 before the adjustment for missing embeddings.
The reader gives a 0.12 bonus to user messages for personal questions or to assistant messages for questions about prior advice.
For other questions it gives user messages a smaller 0.06 bonus.
When every eligible keyword candidate has an embedding, the reader gives more weight to messages containing a range of terms.
The bonus stops at 24 distinct terms.
Repeating a word adds nothing.
When embeddings are missing, the reader shifts weight toward keyword coverage, the start of the conversation and unindexed assistant replies about prior advice or shared discussions.
The shift reaches full strength when half the keyword candidates lack embeddings.
A short correction can rank below a more detailed earlier statement.
A speaker label can be misleading.
Check attribution, later corrections and the surrounding messages before relying on a result.
The same role, source and date filters apply.

### A shorter first page

Use `--mode passages --brief` or set `brief: true` with `mode: "passages"` in the local MCP reader.
The limit is still a maximum.
When the top results stand apart, the first page can end early.
For a timeline, a comparison or anything that depends on corrections, follow `next_offset` with the same query, filters and brief option.
Use the returned offset even when the first page contains only one message.
Switching modes between pages can skip a citation or show it twice.

Brief search can reorder the first ten matches without another model call.
It gives extra weight to detail and English phrases that can signal a change, and less to questions and openings that sound like acknowledgments.
A close match from a second conversation can bring a later correction or an earlier plan onto the first page.
For questions containing "you", the reader can also keep a nearby reply from the other side of a user and assistant exchange.
These preferences depend on relevance scores and do not establish which message came last.
A short confirmation can still be the best evidence.

When a neutral question names a speaker shown on one of the first ten citations, brief search uses a different order.
It matches the full speaker label as consecutive words, ignoring case and punctuation.
A name mentioned only inside a quote cannot activate this preference.
The reader reduces the usual bonus for long, varied text and favors first-person language, matching speakers and distinctive question terms.
English cues for lists, comparisons and hypothetical questions allow a wider first page.
A name match cannot establish who did something, and a short page can omit a correction.
See the [paired speaker results](../experiments/memory-bench/named.md) for coverage after continuing.

The rule leaves the usual order and page size alone when any keyword candidate lacks an embedding.
Otherwise the same candidates remain available through pagination while the underlying records and search conditions stay the same.

### Optional local scoring for a named speaker

To spend more local computation on the first result, combine `--brief` with `--rerank` in passages mode.
Use `mode: "passages"`, `brief: true` and `rerank: true` in local MCP.

```sh
node scripts/tbrain.mjs search "When did Kai join the project?" --mode passages --brief --rerank --limit 10
```

Scoring requires a neutral question and a matching speaker label on an eligible citation in the first ten.
The reader matches the full name and does not infer nicknames.
Other questions and searches with missing keyword embeddings keep the ordinary brief page.
The first scoring request can download the [local reranker](#reranking-local-hybrid-results).
It reads up to 500 characters of each of those ten citations without fetching neighbors.
Ranking adds a preference for a named speaker and can change the first hit.
For a clear lead the page can end after one or two citations.
A named hit can stand alone when the next result comes from another episode and either has no matching speaker or trails a strong match.
Direct questions about a time or place need a smaller lead for a strong match.
Follow `next_offset` for the second citation, especially if the answer could have changed.
See the [first-page comparison](../experiments/memory-bench/single-pages.md) for the rule and its limitations.
When the first hit is from a named speaker in the question, a close alternative from that speaker in the same conversation can move up among the supporting citations.
If the two leaders are close, both keep their positions.
List and comparison cues disable this preference.
The reader can defer weak trailing citations to a later page, with more room for broad questions.
Close scores and broad questions keep at least three citations when available.
The requested limit still applies.
See the [supporting evidence comparison](../experiments/memory-bench/support.md) for gains and losses.

Keep both options and use `next_offset` to check for further evidence.
Without the wide option, the top ten retain the same set of citations when the search conditions and underlying records stay fixed.
If the model fails, restart at offset zero without `--rerank`.
The [paired comparison](../experiments/memory-bench/brief-rerank.md) measures the extra latency, first hits and context size.

On a resident server already using q8 embeddings, try `EMBEDDING_THREADS=6` with `TBRAIN_RERANK_WORKERS=3` if you have CPU and memory to spare.
The [local replay](../experiments/memory-bench/spin.md) used short questions on an M4 Pro.
The thread setting also affects document indexing.
Keep the default two embedding threads for bulk work unless you measure an improvement on your own data.
A one-off CLI search also pays model startup costs.

### Looking for supporting messages beyond the first ten

If an answer needs a follow-up message that ordinary brief search missed, try adding `--wide`.
In local MCP, set `wide: true` alongside `mode: "passages"`, `brief: true` and `rerank: true`.

```sh
node scripts/tbrain.mjs search "What did Kai build?" --mode passages --brief --rerank --wide --limit 10
```

The first two results and the first page length stay the same as with ordinary brief reranking.
For eligible questions the reader can score up to ten more messages, giving extra weight to the leading speaker in the same conversation.
That can move a useful follow-up into the first page or displace a relevant message.
The extra scoring takes time and waits until a request needs results past the first two.

For neutral questions, a short reply can compete with longer messages after the first ten database matches without a bonus for vocabulary size.
This applies when all keyword candidates have embeddings and no candidate carries a user, Tony or assistant speaker role.
The change can affect later pages even if no visible speaker name matches and the local model skips reranking.
See [short reply coverage](../experiments/memory-bench/short-replies.md) for gains and losses.

After the original first-page boundary of at least two hits, wide reranking favors messages within 300 characters of the leading passage in the same episode.
It also reduces the penalty for matches from the second batch.
A nearby message can be unrelated, so check the source before relying on it.
Changing the requested limit does not change the order.
See [continuation coverage](../experiments/memory-bench/followups.md) for the paired results.

The same citation filters apply.
Keep all three options and follow `next_offset` to see the full set of twenty when available.
See the [wide passage comparison](../experiments/memory-bench/wide-passages.md) for coverage and timing.

## Searching more conversations

If the first page misses part of a timeline or comparison, try `wide: true` in local hybrid search.
The CLI equivalent is `--wide`.

```sh
node scripts/tbrain.mjs search "Which conferences did I attend?" --mode hybrid --wide --limit 20
```

Use the default one citation per conversation or set `per_episode` to 1.
Wide search keeps up to the first ten ordinary hybrid hits in order before reranking.
It then fills later positions from up to 40 keyword and 40 semantic conversations, counting each conversation once.
For these additional results the minimum similarity falls to 0.40, and keyword and semantic ranks carry equal weight.
The same source, speaker, date and visibility checks apply.
This can surface weaker evidence.
Verify it with the supplied read instructions.
If you also enable reranking, the new candidates can enter the first ten and only the first hit is fixed.

The [paired search comparison](../experiments/memory-bench/wide.md) reports how often wider retrieval found supporting conversations and how often it found the exact messages.

## Ranking by match strength

Try `mode: "blend"` on the local MCP or the following CLI search when a weaker keyword match leads and the archive has embeddings.

```sh
node scripts/tbrain.mjs search "Who arranged the reunion?" --mode blend
```

Blend uses the same wide candidate lists, filters and citation choices as `--mode hybrid --wide`.
It does not require the wide flag.
It scores how strongly each conversation matches by keyword and vector similarity relative to the other candidates.
For general questions with multiple search terms, it favors distinct terms in one passage or two neighboring passages.
Personal questions, requests for past advice and questions recognized as shared discussions keep the previous scoring.
You still get one passage, so read the surrounding conversation to check the other clues.
This can change the very first result, even when the leading keyword hit was correct.
The default search and hosted tools are unchanged.

Blend accepts only one citation per conversation.
It uses the same local embedding model and supports the same optional reranking as wide hybrid search.
On its own, `--rerank` keeps blend's first result.
Keep the mode unchanged between pages.
See the [LoCoMo and LongMemEval comparisons](../experiments/memory-bench/blend.md) for the tradeoffs.

### Scoring a citation in context

Use `contextual: true` in local blend search to reconsider which conversation comes first.

```sh
node scripts/tbrain.mjs search "Who arranged the reunion?" --mode blend --contextual
```

The local MiniLM model scores up to ten conversations, even on a short first page.
It can use one message on each side of the citation in the same conversation.
It skips redacted and sender-deleted neighbors without looking farther.
With a role or date filter it scores only the citation.
The citation has priority within a 700-character excerpt, with up to 240 characters from the end of the preceding message.
The tokenizer can truncate the question and excerpt together at 192 tokens.

The scorer groups the four longest excerpts in pairs and the rest in groups of three.
Set `TBRAIN_RERANK_WORKERS=3` to run up to four batches concurrently on a local CPU.
The default is serial and uses the same groups.
Quantized scores depend on the other excerpts in each batch, so rankings can differ from v0.106.0.

This option can replace the leading result and adds local inference time.
It never changes the cited passage chosen for a conversation.
An adjacent message can explain why the conversation ranked highly.
Use the hit's read instruction to verify the original words and attribution.
Keep `--contextual` on when following `next_offset`.
Use it only in blend mode.

For an additional scoring pass, combine `--contextual` with `--rerank` or set both fields to true in local MCP.
The wider view can include two messages per side, with up to 300 preceding characters and the same 700-character total budget.
A redacted or deleted message blocks that direction.
The model scores the wider view first and gives it more weight than the narrower one.
When both sets of excerpts are identical, including under role or date filters, it scores just once.
This combination can change the first result.
Keep both flags on subsequent pages.
It adds no extra text to the reply.

With either contextual setting, `--limit 1` at offset zero skips a scoring pass if the largest possible remaining score change cannot alter the winner.
The local MCP can reuse that winner for a repeated one-result request on the same database snapshot.
The reader still scores the remaining candidates before returning a later position.
See [measurements and tradeoffs](../experiments/memory-bench/combined.md) before paying for a second pass.

### Looking for more supporting conversations

When several conversations might contain different parts of an answer, use `deep: true` with local blend search.

```sh
node scripts/tbrain.mjs search "Who arranged each reunion?" --mode blend --deep --limit 10
```

This enables both contextual scoring and reranking.
It keeps the first five combined hits, then uses the wider view to order the remaining candidates through position twenty.
It preserves the cited passage for each conversation and the order after twenty.
When at least half the conversations in the scoring window have five close matches, positions six through twenty can favor a sustained discussion.
The reader uses only passages already eligible for this search and skips this adjustment when a keyword candidate lacks an embedding.
Repeated statements can also be duplicates.
Check [the coverage tradeoff](../experiments/memory-bench/repeated.md) before relying on the order.
The same withdrawal and filter rules apply.
It cannot be combined with an explicit false value for `contextual` or `rerank`.

Keep `--deep` on when following `next_offset`.
Pages entirely within the first five skip the extra pass.
After a longer deep search, the local MCP can [reuse those first five results](../experiments/memory-bench/prefix.md) while the snapshot remains valid.
In the other direction, a short deep request can save up to 21 candidate IDs and their database scores, including one lookahead.
The local MCP can [expand that search](../experiments/memory-bench/expansion.md) without repeating the keyword and vector ranking.
It rereads the required citations and any permitted neighbors, then applies the scoring passes for the requested depth.
A stale snapshot, missing candidate or insufficient shortlist forces a fresh ranking.
A page reaching position six still needs extra scoring.
Use `--context` or `--focus` separately to return the surrounding messages when filters permit.
See [deep blend measurements](../experiments/memory-bench/depth.md) for the effects on coverage and latency.

### Overlapping local searches

Searches in the same process can reuse pending model work.
A pending query embedding requires identical input and the same embedding function.
A pending scoring pass requires the same scorer, query and ordered excerpts.
Each request still reads its own eligible evidence, checks attribution and returns its own page.
Failures reach callers waiting for that computation and a later request can retry.
Cache eviction can lead to another computation while the first finishes.

When a single page covers what you need, request it once.
Use `next_offset` when you need more.
The [timing comparison](../experiments/memory-bench/overlap.md) measures overlapping requests in a resident process.
Separate CLI invocations cannot share these caches.

A resident reader can also reuse the candidate IDs for a wide brief search that stopped after one or two hits.
For a repeat of the short page it reads the requested citations and one more message to check for continuation.
When you continue beyond the leading pair it rereads the original candidates and finishes scoring before returning more citations.
The reader checks the database snapshot, permissions and attribution again.
A changed snapshot, incomplete read or request beyond the saved range requires a fresh search.
See the [repeat and continuation measurements](../experiments/memory-bench/resume.md).

### Returning the messages around a citation

When a match is a short reply, ask local blend search to include the question and nearby replies.

```sh
node scripts/tbrain.mjs search "Who arranged the reunion?" --mode blend --contextual --context 2 --limit 3
```

In local MCP use `context: 2` on `search_archive` with `mode: "blend"`.
`contextual` changes ranking.
`context` controls what you see and works with or without contextual scoring.
Omitting it or setting it to zero keeps the original response.
Positive values from 1 through 12 add `before` and `after` arrays to each hit in source order.
The limit and continuation offset still count ranked conversations.
Each side stops at the episode boundary or the first redacted or sender-deleted passage.
Use a source filter if needed.
Role and date filters cannot be combined with a positive context size.

Each neighbor has its own ID, attribution, trust markers and read instruction.
Its source and revision are those of the parent hit.
Quote the message that actually supports the answer.
For a truncated neighbor, use its read instruction to go beyond the first 512 characters.
A page of five hits with context 12 can include up to 125 messages.
Start with context 2 and expand only when the question needs it.
See [the LoCoMo measurements](../experiments/memory-bench/windows.md) for the coverage and response size tradeoff.

### Choosing a few relevant neighbors

Use `--focus N` when the answer may be a few turns away and you want a smaller response.

```sh
node scripts/tbrain.mjs search "Which trail did Alice take?" --mode blend --contextual --focus 2 --limit 3
```

In local MCP set `focus: 2` on `search_archive` in blend mode.
Each result keeps its primary citation and up to two other messages in total.
The reader considers up to twelve visible neighbors on each side and stops at redacted or sender-deleted messages.
Choose a cap from 1 to 24.
Omit `context`, role and date filters.
The ranking of conversations and continuation offsets stay the same.

The selected messages appear in source order with possible gaps.
A `relative_position` of -2 means two passages before the citation and 1 means the next passage.
`omitted_neighbors` counts visible candidates skipped within the inspected range.
It says nothing about earlier or later history beyond that range.
A skipped turn could contain a correction.
Use `--context` instead when continuity matters, and follow the original read instructions before quoting.
See [focused context measurements](../experiments/memory-bench/focus.md) for the coverage and response sizes.

## Reranking local hybrid results

When the first results are on topic but the answer is hard to find, try `rerank: true` in local hybrid search.

```sh
node scripts/tbrain.mjs search "Which shop repaired my bike?" --mode hybrid --per-episode 5 --rerank --limit 5
```

To reduce local scoring latency on a machine with spare CPU and memory, set `TBRAIN_RERANK_WORKERS=3` before starting the local MCP or CLI.
For example, run the following command for one search.

```sh
TBRAIN_RERANK_WORKERS=3 node scripts/tbrain.mjs search "Which shop repaired my bike?" --mode hybrid --per-episode 5 --rerank --limit 5
```

Values 1 through 3 enable that many extra local workers.
Leave the variable unset or use 0 for serial scoring.
The setting only applies when you request reranking.
Each worker runs a separate copy of the scoring model with two inference threads.
In a [local timing comparison](../experiments/memory-bench/parallel-scoring.md), three workers saved about 91 ms per scoring request and increased peak process memory by about 313 MiB.
With two extra workers and four batches, the workers start the two largest estimated workloads while the main session handles the two smaller ones in sequence.
With three extra workers, a full contextual batch of ten passages also starts the heavier groups first.
The scorer keeps the original groups together because changing them can change quantized scores.
See [paired search timings](../experiments/memory-bench/scoring-time.md) for the effect with two and three extra workers.
If a worker is unavailable or busy, the main model scores its batch.
The workers share the five-minute idle timeout of the main scoring model.

The first use can download a second model, [MiniLM](https://huggingface.co/Xenova/ms-marco-MiniLM-L-6-v2), to the local model cache.
Scoring runs locally with the question and up to 700 characters from each of up to 20 eligible passages.
Each question and passage pair is truncated to 192 tokens.
The first result stays fixed.
Other passages in that prefix can move up or down, including across conversations.
Ranking favors a user message for personal questions or a matching assistant reply for questions about prior advice.
For questions about counts or timelines, reranking also favors close vector matches and user reports of past activity.
It skips the event preferences for recognized questions about a previous assistant reply or a shared discussion.
With the default one citation per conversation, the speaker and event preferences carry less weight because the chosen message may represent only part of the discussion.

With `--rerank` and either wide hybrid or blend mode, count and timeline questions can trigger another local scoring pass.
The model sees up to 700 characters from the user message at the start of each selected conversation.
This can help when the selected citation is a reply that leaves out the topic.
If there is no eligible user opening, that position reuses its citation.
The extra pass is skipped when no opening qualifies or when you set a role or date filter.
If user openings have embeddings, the reader also compares each opening with the other openings in the first five hybrid results.
It favors conversations that share a topic, which can help when you described the same activity in different words.
When a question covers several topics, a conversation about a less common topic can move down even if it contains part of the answer.
The comparison needs at least two other indexed openings and makes no additional model calls.
For personal counts and timelines, the reader keeps the first 15 candidates for scoring.
It fills the last five slots from positions 16 through 40 using topic similarity and original rank.
It also favors user openings that use first-person language.
This can bring an indirect mention forward or push down a relevant conversation.
For personal questions with "how many" or "total" and without "ago", the reader can reorder the first ten conversations when their openings show topic agreement.
Within those ten, [count ranking](../experiments/memory-bench/counts.md) puts more weight on shared topics and sets aside the speaker and tense preferences for the individual citation.
It keeps the first hit fixed and preserves relative order within the new first five and within the next five.
Even a short first page can require reading up to 40 candidates before scoring 20.
For personal questions containing "ago", a user opening such as "I just finished the course" can move a conversation up among the scored results below the first five.
If the same opening also mentions "today", "this morning", "this afternoon" or "this evening", the conversation can move from the next five into the first five.
This preference requires one citation per conversation and keeps the first result, the same ten conversations and their original citations.
This [recent action preference](../experiments/memory-bench/actions.md) uses English wording only.
It does not check when the event happened.
Opening text never replaces the cited passage.
See the [opening message](../experiments/memory-bench/openings.md), [topic similarity](../experiments/memory-bench/similarity.md) and [candidate selection](../experiments/memory-bench/pool.md) comparisons for latency and coverage.

Use a higher per-conversation cap when you need several specific messages.
With local hybrid reranking and a cap above one, "how many" or "total" can favor a user message that starts a conversation.
This can help when follow-up questions repeat keywords from the original report, but it can also push a later correction lower.
On a personal count, a second citation from the same conversation can give way to an opening user message from a different conversation.
That message must signal a change of topic such as "by the way" and include a digit, a time clue or a first-person action report.
The reader keeps repeated citations with a digit or a recognized action report in their first 700 characters.
An aside can be unrelated and written numbers may go unrecognized.
See the [count comparison](../experiments/memory-bench/asides.md) for the measured tradeoff.
When a question compares the order of two events, such as "Which came first, the repair or the trip?", the reader can favor a user message mentioning a duration.
A duration may describe a plan or an unrelated activity and does not establish when an event happened.
See the [event comparison results](../experiments/memory-bench/durations.md) for coverage and the limits of reordering.
The count and event comparison steps can replace the fourth and fifth citations from within the first ten only if all conversations represented in the original top five remain.
It skips both preferences for recognized questions about advice or a shared discussion.
The [single-citation comparison](../experiments/memory-bench/sessions.md) reports conversation and message coverage separately.
Messages without an embedding can still match by keyword and receive a model score.
For personal questions, a second pass favors user accounts of past activity in positions 11 through 40.
It orders up to 40 eligible passages when a page overlaps that range and limits each model pass to 20 candidates.
This pass leaves the first ten in their original reranked order.

For personal requests such as "Can you recommend a restaurant for me?", local hybrid reranking with multiple citations per conversation can then move user messages from positions four through forty into slots four and five.
It looks for English cues such as "I prefer" or "I am allergic to" in the first 700 characters.
These cues can surface an old or unrelated remark and displace a conversation from the first five.
They do not establish a current preference.
Even a short first page can read forty eligible messages, with at most twenty scored by the model.
See the [recommendation comparison](../experiments/memory-bench/preferences.md) for the effect on early results and search time.

Personal age questions and spending comparisons have a separate final step with local hybrid reranking and a cap above one.
This step takes precedence over recommendation matching.
It considers up to fifty eligible citations even on short pages and keeps the first result.
An explicit age such as "I turned 30" can enter the fourth or fifth slot from another conversation.
For spending comparisons, a user message with a currency figure can replace a follow-up from the same conversation in slots two through five.
An opening with a price takes priority over a later price, so a correction may move down.
The reader does not infer who an age refers to or whether a quoted price was paid.
See the [age and spending comparison](../experiments/memory-bench/quantities.md) for results and timing.

With local hybrid reranking and a cap above five, a personal count or timeline question or one containing "did I" or "did we" also favors user reports after position forty.
An opening user message gets the strongest speaker preference.
The [later page comparison](../experiments/memory-bench/personal-tail.md) keeps the first forty results fixed.
When forty matches are already available, the reader can also include a weaker opening user message from a ranked conversation with space under its cap.
The opening needs cosine similarity of at least 0.35, a verified user role and another turn in the same conversation with similarity of at least 0.45.
Both turns must pass the search filters.
The [opening message comparison](../experiments/memory-bench/later-openings.md) measures which results move beyond fifty.
For personal money questions in this mode, the reader also favors messages from either speaker that give a currency amount.
For other timeline questions, when no extra opening qualifies, one later user message with a relative time clue can fill that slot.
It needs similarity of at least 0.40 and the same second match and role checks.
The [money and timeline comparison](../experiments/memory-bench/history-details.md) reports both effects separately.
A relevant assistant response can move lower, so use the role filter when you need a reply.
English words like "yesterday" are clues and never supply a date.
These preferences can be wrong.
Use the role filter when the speaker matters.

The result count, passage text, permissions and citation IDs are unchanged.
Scoring can add latency and does not retrieve new candidates.
The process keeps up to 32 sets of scores keyed by hashes of the exact question and ordered excerpts.
When the database snapshot allows it, repeated requests reuse the final order of IDs and reread only the requested page plus one lookahead passage.
The local MCP can reuse that order when you change the page size.
For example, after asking for the first 20 results of a personal search, you can request the first five or the next 20 without repeating the ranking.
An initial lookup can read one extra passage to check for another page.
If the saved IDs do not cover the ranking depth and the page with its lookahead, the reader ranks again unless it already saw the end of the results.
It rechecks eligibility and reads current text on every request.
If model loading or scoring fails, the request reports `unavailable`.
To retry without reranking, start again at offset zero and omit the option.

## Search continuation

`search_archive` and the portable `search` command accept the returned `next_offset`, including positions beyond 100,000 matches in literal mode.
Each response still returns at most 20 hits.
Keep the same mode, query, wide setting, reranking setting, per-episode cap and filters on later pages.
Concurrent captures can change search order, so pagination is not a fixed snapshot of the archive.

## One Tbrain connection

Use `scripts/tbrain-mcp.mjs` for local stdio.
It shares one PostgreSQL pool and one recall model across the archive and approved memory tools.
The default catalog stays compatible with archive clients.
The launching client can set `TBRAIN_MEMORY_ACCESS=read` to add list_reminders and read_write_receipt.
Only `TBRAIN_MEMORY_ACCESS=write` also registers remember and mark_complete.
Set this in the trusted client's process environment, outside the shared database file.
An explicit user instruction and the user's exact words are still required for every approved write.
Use a fresh request_id for a fresh instruction and reuse it only for identical retries.

Archive capture remains independent.
It requires `TBRAIN_ALLOW_CAPTURE=1` and a configured source in `TBRAIN_ALLOWED_SOURCE_IDS`.
Archive evidence does not become an approved memory.
Do not grant memory write access to clients that only need archive capture.
Keep the legacy launcher during transition and verify discovery, read-only denial, receipts and restart on a disposable installation before retiring a client registration.

### Optional semantic coverage for long readable stories

Rehearse the additive schema with `BRAIN_SCHEMA=brain_dev npm run recall:migrate` on an isolated sandbox.
Use the existing authorized migration process before enabling this option elsewhere.
Set `TBRAIN_STORY_PASSAGES=1` for an unscoped `node scripts/embed-sweep.mjs --limit 64 --max-seconds 30` run.
Repeat until the global index status reports completion.
The sweep fills ordinary vectors first.
Each extra row slot covers one approved readable body and commits its offsets and vectors together.
A source or receipt filter always excludes nodes.
The trigger invalidates derived values on any title, raw or readable change.
No archived evidence is copied into these fields.

The byte threshold conservatively selects bodies that may exceed the character cap, including some shorter multilingual bodies.
At most three excerpts sample the beginning, middle and end, each bounded to 384 UTF-16 code units or the configured model cap if smaller.
Text search still covers intervening words.
Existing head vectors stay usable, so unset the option to roll back without altering saved stories.
Set the same option on the recall process to search those excerpts alongside the usual head vectors.
The added search compares eligible windows directly, so latency and storage grow with the number of indexed long stories.
The strongest window must clear the normal semantic threshold and outrank its own head to replace the usual preview.
A matching excerpt includes `body_offset` in UTF-16 units, measured from the beginning of the readable body.
Use `get_node` to inspect the full story before relying on a match.

## Optional read projections

Install the core, recall and archive schemas first.
Run `BRAIN_SCHEMA=brain_dev npm run scale:migrate` to rehearse on a sandbox.
With explicit production approval, `BRAIN_SCHEMA=public npm run scale:migrate -- --authorize-production` rehearses in `brain_dev` before applying to `public`.
The migration briefly blocks writes while it initializes derived data.
It leaves source records and original exports untouched.
A lock timeout rolls back the affected schema.
The same command reconciles counts and fills missing archive metadata after a restore.
Readers without these tables or read privileges use the original queries.

After installing the read projections, rehearse export paging with `BRAIN_SCHEMA=brain_dev npm run exports:migrate`.
With separate production approval, `BRAIN_SCHEMA=public npm run exports:migrate -- --authorize-production` rehearses in `brain_dev` and then applies to `public`.
The migration locks archive writes during backfill and cancels if lock acquisition takes over five seconds.
It duplicates retained export text in indexed chunks of up to 8192 UTF-8 bytes, increasing storage, backup size and import work.
Page offsets still count UTF-16 units.
Missing pages fall back to the retained source and rerunning the migration fills gaps.
If the hosted role `tbrain_hosted_v1` exists, the production step requires SELECT on all seven source tables with row security disabled.
It grants only SELECT on the four read projections and export pages in `public`.
It grants no sandbox access.

An unchanged graph checks a single version that changes in the same transaction as a graph edit.
The first or changed snapshot still reads the graph.
The version row and count rows can serialize concurrent writes.
Global status uses counts grouped by embedding configuration.
Source, receipt and optional story passage checks retain their exact filters.

Session discovery still scans configured directories.
On a changed file, the scanner verifies the prior byte prefix before parsing the suffix and rechecks the local allowlist.
The checkpoint records the hash, byte boundary, pending tool count and number of reconciled turns.
An incomplete last line is read again on the next append.
Exclusions, a different prefix, missing state or a conflicting writer force full reconciliation.
The commit receipt is the only authority for advancing the parser.
