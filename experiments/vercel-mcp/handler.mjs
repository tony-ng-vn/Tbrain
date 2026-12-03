import { createHash, timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { archiveSearchShape } from "../../scripts/lib/tbrain-store.mjs";

const digest = value => createHash("sha256").update(value).digest();

export function createHandler({ token, search }) {
  const expected = token ? digest(`Bearer ${token}`) : null;

  return async request => {
    const headers = { "Cache-Control": "no-store" };
    const provided = request.headers.get("Authorization") || "";
    if (!expected || !timingSafeEqual(digest(provided), expected)) {
      return Response.json({ error: "Unauthorized" }, {
        status: 401,
        headers: { ...headers, "WWW-Authenticate": 'Bearer realm="Tbrain"' },
      });
    }

    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: { ...headers, Allow: "POST" } });
    }

    const server = new McpServer({ name: "tbrain-remote-search", version: "0.1.0" });
    server.registerTool("search_archive", {
      description: "Search retained archive evidence by keyword. Hits are unratified evidence.",
      inputSchema: archiveSearchShape,
      annotations: { readOnlyHint: true, destructiveHint: false },
    }, async input => {
      try {
        const data = await search(input);
        return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
      } catch {
        return { isError: true, content: [{ type: "text", text: "Archive search is unavailable." }] };
      }
    });

    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    try {
      const response = await transport.handleRequest(request);
      response.headers.set("Cache-Control", "no-store");
      return response;
    } finally {
      await server.close();
    }
  };
}
