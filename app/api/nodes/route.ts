import { requirePasskey } from "../../../lib/passkey.mjs";
import { cloudAuth } from "../../../lib/cloud-auth.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pool } from "@/lib/db";
import { validateNodeInput } from "@/lib/validation";

const sql = readFileSync(join(process.cwd(), "lib/save-story.sql"), "utf8");

// Validation and approval stay at the single POST /api/nodes boundary.
export async function POST(request: Request) {
  const denied = await cloudAuth().authorize(request, pool);
  if (denied) return denied;
  const start = performance.now();
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const reference = request.headers.get("x-tbrain-reference");
  const when = reference ? new Date(reference) : new Date();
  if (!Number.isFinite(when.getTime()) || Math.abs(Date.now()-when.getTime()) > 300000)
    return Response.json({error:"Stale save request"},{status:400});
  const parsed = validateNodeInput(payload, when);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });

  if (cloudAuth().hosted) {
    const gate = await requirePasskey(request,pool,["story",parsed.value]);
    if (gate) return gate;
  }
  try {
    const validated = performance.now();
    const { rows } = await pool.query(sql, [JSON.stringify(parsed.value)]);
    // PostgreSQL already emitted JSON. Keep exact text without a parse and re-encode.
    const headers = new Headers({ "Content-Type": "application/json" });
    if (process.env.TBRAIN_TIMING === "1") {
      headers.set("Server-Timing", `validate;dur=${validated - start}, save;dur=${performance.now() - validated}`);
    }
    return new Response(rows[0].result, { status: 201, headers });
  } catch (error) {
    // Driver errors can contain credentials or private story text.
    const code = (error as { code?: string })?.code;
    if (code === "23503") {
      return Response.json({ error: "a connection points at a node that does not exist" }, { status: 400 });
    }
    if (code === "23514" || code === "22P02" || code === "22P05") {
      return Response.json({ error: "the node or a connection was rejected" }, { status: 400 });
    }
    return Response.json({ error: "could not save the node" }, { status: 503 });
  }
}
