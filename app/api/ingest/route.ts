import { pool } from "@/lib/db";
import { importPacket } from "@/lib/cloud-import.mjs";
import { cloudAuth } from "../../../lib/cloud-auth.mjs";
import { NextResponse } from "next/server";
import { runIngest } from "@/lib/ingest";

// Hosted imports require a live session, same origin and a signed transfer.
// The local sync has no request body. Require a non-simple request for both.
export async function POST(request: Request) {
  const denied = await cloudAuth().authorize(request, pool);
  if (denied) return denied;
  if (request.headers.get("x-fuzzy-brain-sync") !== "1") {
    return NextResponse.json({ error: "missing required sync header" }, { status: 403 });
  }

  if (cloudAuth().hosted) {
    const packet = await request.json().catch(() => null);
    return importPacket(pool, packet, process.env, request);
  }
  const result = await runIngest();
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.alreadyRunning ? 409 : 500 });
  }
  return NextResponse.json({ output: result.output }, { status: 200 });
}
