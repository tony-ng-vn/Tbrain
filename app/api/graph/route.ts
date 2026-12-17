import { cloudAuth } from "../../../lib/cloud-auth.mjs";
import { pool } from "@/lib/db";
import { graphSnapshot, readGraph, readGraphDetail } from "@/lib/read-graph";

export async function GET(request: Request) {
  const denied = cloudAuth().deny(request);
  if (denied) return denied;
  try {
    const params = new URL(request.url).searchParams;
    const headers = { "Cache-Control": "private, no-store", Vary: "X-Tbrain-View" };
    const kind = params.has("node") ? "node" : params.has("edge") ? "edge" : null;
    if (kind) {
      const id = params.get(kind)!;
      if (params.size !== 1 || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
        return Response.json({ error: "Invalid graph ID." }, { status: 400, headers });
      }
      const detail = await readGraphDetail(pool, kind, id);
      return detail ? Response.json(detail, { headers }) :
        Response.json({ error: "Graph item not found." }, { status: 404, headers });
    }
    const preview = request.headers.get("x-tbrain-view") === "preview";
    const json = await readGraph(pool, preview);
    return graphSnapshot(json, preview ? request.headers.get("X-Tbrain-Since") : null,
      request.headers.get("if-none-match"), preview);
  } catch {
    return Response.json({ error: "Could not read the graph." }, { status: 503 });
  }
}
