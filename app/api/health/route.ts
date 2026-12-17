import { cloudAuth } from "../../../lib/cloud-auth.mjs";
import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

// GET /api/health -- verifies the database connection is alive.
export async function GET(request: Request) {
  const denied = await cloudAuth().authorize(request, pool);
  if (denied) return denied;
  try {
    const { rows } = await pool.query("select 1 as ok");
    return NextResponse.json({ ok: rows[0].ok === 1, database: "up" });
  } catch {
    return NextResponse.json(
      { ok: false, database: "down", error: "Database unavailable." },
      { status: 503 },
    );
  }
}
