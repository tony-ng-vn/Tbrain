import { pool } from "@/lib/db";
import { review } from "@/lib/approval.mjs";

export async function GET(request: Request) {
  return review(request, pool);
}
export { GET as POST };
