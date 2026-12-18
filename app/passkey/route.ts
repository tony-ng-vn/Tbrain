import { pool } from "@/lib/db";
import { enrollment } from "@/lib/passkey.mjs";

export function GET(request: Request) {
  return enrollment(request, pool);
}
export { GET as POST };
