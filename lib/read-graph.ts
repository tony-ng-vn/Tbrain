import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool } from "pg";

const sql = readFileSync(join(process.cwd(), "lib/read-graph.sql"), "utf8");

export async function readGraph(db: Pick<Pool, "query">): Promise<string> {
  const { rows } = await db.query(sql);
  return rows[0].graph;
}
