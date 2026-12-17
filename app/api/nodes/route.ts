import { writeRustStory } from "@/lib/read-graph";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pool } from "@/lib/db";
import { validateNodeInput } from "@/lib/validation";

const sql = readFileSync(join(process.cwd(), "lib/save-story.sql"), "utf8");

function save(payload: string): Promise<string> {
  if (process.env.TBRAIN_STORY_WRITER !== "rust") {
    return pool.query(sql, [payload]).then(({ rows }) => rows[0].result);
  }
  return writeRustStory(payload);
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
