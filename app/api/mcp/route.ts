import { pool } from "@/lib/db";
import { remoteMcp } from "@/lib/cloud-mcp.mjs";

export async function POST(request: Request) {
  return remoteMcp(request, pool);
}
export { POST as GET, POST as DELETE };
