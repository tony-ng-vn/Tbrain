import { pool } from "@/lib/db";
import { cloudAuth } from "@/lib/cloud-auth.mjs";

export async function GET(request: Request) {
  const auth = cloudAuth();
  const action = new URL(request.url).pathname.split("/").pop();
  if (action === "login") return auth.start();
  if (action === "callback") return auth.finish(request, fetch, pool);
  return new Response(null, { status: 404 });
}

export async function POST(request: Request) {
  const auth = cloudAuth();
  if (!auth.hosted || !new URL(request.url).pathname.endsWith("/logout")) return new Response(null, { status: 404 });
  return auth.logout(request, pool);
}
