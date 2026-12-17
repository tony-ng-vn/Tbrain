import { pool } from "@/lib/db";
import { cloudAuth } from "@/lib/cloud-auth.mjs";
import { digest, privateHeaders, randomToken } from "@/lib/cloud-mcp.mjs";

export async function POST(request: Request) {
  const auth = cloudAuth();
  if (!auth.hosted) return new Response(null, { status: 404 });
  const denied = await auth.authorize(request, pool);
  if (denied) return denied;
  const form = await request.formData();
  const id = form.get("revoke");
  if (typeof id === "string" && /^[a-f0-9-]{36}$/.test(id)) {
    await pool.query("update tbrain_access.grants set revoked=true where id=$1", [id]);
    return Response.redirect(process.env.TBRAIN_ORIGIN + "/agents", 303);
  }
  const label = String(form.get("label") || "").trim();
  if (!label || label.length > 80) return new Response(null, {status:400});
  const token = randomToken();
  await pool.query("insert into tbrain_access.grants(label,digest,capture,memory_write) values ($1,$2,$3,$4)",
    [label, digest(token), form.get("capture") === "yes", form.get("memory") === "yes"]);
  return new Response("Copy this bearer token now. Tbrain will not show it again.\n\n" + token +
    "\n\nReturn to /agents to revoke access.", {headers:{...privateHeaders,"Content-Type":"text/plain; charset=utf-8"}});
}
