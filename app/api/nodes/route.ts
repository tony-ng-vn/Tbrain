import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pool } from "@/lib/db";
import { validateNodeInput } from "@/lib/validation";

const sql = readFileSync(join(process.cwd(), "lib/save-story.sql"), "utf8");

function save(payload: string): Promise<string> {
  if (process.env.TBRAIN_STORY_WRITER !== "rust") {
    return pool.query(sql, [payload]).then(({ rows }) => rows[0].result);
  }
  // A timeout or disconnected pipe can follow a commit. Never retry a write.
  return new Promise((resolve, reject) => {
    const child = execFile(join(process.cwd(), "target/release/tbrain-story"), [], {
      env: { NODE_ENV: process.env.NODE_ENV, DATABASE_URL: process.env.DATABASE_URL, TBRAIN_STORY_WRITER: "rust" },
      encoding: "utf8", timeout: 30_000, maxBuffer: 128 * 1024 * 1024,
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin!.on("error", reject).end(payload);
  });
}

// Validation and approval stay at the single POST /api/nodes boundary.
export async function POST(request: Request) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const parsed = validateNodeInput(payload);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });

  try {
    const result = await save(JSON.stringify(parsed.value));
    return Response.json(JSON.parse(result), { status: 201 });
  } catch (error) {
    // Driver and child errors can contain credentials or private story text.
    const code = (error as { code?: string | number })?.code;
    if (code === "23503" || code === 2) {
      return Response.json({ error: "a connection points at a node that does not exist" }, { status: 400 });
    }
    if (code === "23514" || code === "22P02" || code === "22P05" || code === 3) {
      return Response.json({ error: "the node or a connection was rejected" }, { status: 400 });
    }
    return Response.json({ error: "could not save the node" }, { status: 503 });
  }
}
