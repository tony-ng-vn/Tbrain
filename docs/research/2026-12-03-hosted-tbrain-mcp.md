# Hosting Tbrain MCP

Run the existing Tbrain MCP on one always-on Linux host near the Polygres database and move the OpenAI Secure MCP Tunnel client to that host.
This gives authorized OpenAI clients access while the Mac sleeps and keeps the existing stdio entry point.
Pick the region after confirming the database location.

## Current request path

The Mac runs the installed Node MCP process, which sends queries to the hosted Polygres database.
The remote ChatGPT path documented in the repo reaches the Mac through the OpenAI tunnel.
The MCP already reuses a database connection pool, and semantic recall can reuse a loaded embedding model and cached query embeddings within the process.
A new deployment could reduce database round-trip time and duplicate model loads, depending on where the current time goes and whether the clients share a long-lived process.

Sources are the [Tbrain operating guide](../tbrain.md), the [MCP entry point](../../scripts/tbrain-mcp.mjs), the [resident database pool](../../scripts/fuzzy-brain-mcp.mjs), and the [embedding code](../../scripts/lib/embeddings.mjs).

## Hosting options

- **Always-on Linux VM with OpenAI Secure MCP Tunnel.** Run the stdio command under the tunnel client and let the host supervise the client.
  This is the smallest transport change for the existing ChatGPT integration, and the MCP can operate without an inbound public listener.
  You pay for an always-on machine and maintain its OS and runtime.
  [OpenAI Secure MCP Tunnel guide](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
- **Managed worker with the same tunnel.** A paid Render background worker is a candidate because it runs continuously and can make outbound requests.
  Confirm the region and available resources for the embedding model, and verify that the tunnel and MCP restart together in the worker environment.
  [Render background workers](https://render.com/docs/background-workers)
- **Hosted Streamable HTTP endpoint.** If Codex and other MCP clients need a shared URL, add a Streamable HTTP entry point that reuses Tbrain's existing tools on an always-on host.
  Codex supports bearer tokens and OAuth, and OAuth is the MCP standard for HTTP client authorization.
  This adds transport and access-control work, including server-side checks for read and write permissions where those need to differ.
  [Codex MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli), [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

## Measure before switching clients

Measure end-to-end tool time for a lightweight read and a fixed set of semantic recall queries on the Mac and the candidate host.
Check first calls after idle and repeated calls separately, and record median and p95 for warm runs.
Separate embedding time from database time so a faster connection cannot hide a slower model.
Use a host with enough RAM for the model, retain its model cache across restarts, and check that the hosted setup works while the Mac is asleep.
Keep ingestion of Mac-local session files on the Mac because the hosted process cannot read those files directly.
The read-only HTTP preview was verified against hosted PostgreSQL.
The hosted full MCP and the speed comparison are untested.
See the [Vercel preview instructions](../../experiments/vercel-mcp/README.md) for the narrower deployment.
