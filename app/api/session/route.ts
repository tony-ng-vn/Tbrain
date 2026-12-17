import { pool } from "@/lib/db";
import { uploadSession } from "@/lib/session-upload.mjs";

export async function POST(request: Request) {
  return uploadSession(request, pool);
}
