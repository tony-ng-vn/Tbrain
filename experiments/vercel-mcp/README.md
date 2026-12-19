# Tbrain archive search on Vercel

This experiment serves one Streamable HTTP tool, `search_archive`, using Tbrain's existing lexical query.
The tool returns unratified archive evidence and requires a bearer token before discovery or calls.
The service needs a separate PostgreSQL login with SELECT access to the archive tables.
It uses no embedding model.

## Run the local test

Install Tbrain's dependencies, then run `node --test experiments/vercel-mcp/handler.test.mjs` from the repository root.

## Preview configuration

Deploy as a standalone Vercel Node function.
Use an `api/mcp.js` entry point that re-exports the default from `experiments/vercel-mcp/entry.mjs`.
Include the imported modules under `scripts/` and install `@modelcontextprotocol/sdk`, `chrono-node`, `pg`, and `zod` using the versions in Tbrain's package manifest.

Set `TBRAIN_MCP_TOKEN` as a sensitive preview variable.
For a preview with synthetic records, set `TBRAIN_MCP_FIXTURE=1`.
For real archive search, remove fixture mode and set `TBRAIN_READONLY_DATABASE_URL` as a sensitive preview variable.
The schema defaults to `public` and can be overridden with `TBRAIN_READONLY_SCHEMA`.

Keep the database login limited to SELECT on `evidence`, `episodes`, `sources`, `archive_messages`, and `archive_records`.
