import { createHash } from "node:crypto";
import { pool } from "@/lib/db";
import { readGraph } from "@/lib/read-graph";

export async function GET(request: Request) {
  try {
    const json = await readGraph(pool);
    const tag = '"' + createHash("sha256").update(json).digest("base64url") + '"';
    const headers = { ETag: tag, "Cache-Control": "private, no-store" };
    if (request.headers.get("if-none-match") === tag) return new Response(null, { status: 304, headers });
    return new Response(json, { headers: { ...headers, "Content-Type": "application/json" } });
  } catch {
    return Response.json({ error: "Could not read the graph." }, { status: 503 });
  }
}
