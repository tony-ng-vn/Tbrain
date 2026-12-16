import { pool } from "@/lib/db";
import { readGraph } from "@/lib/read-graph";

export async function GET() {
  try {
    return new Response(await readGraph(pool), {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json({ error: "Could not read the graph." }, { status: 503 });
  }
}
