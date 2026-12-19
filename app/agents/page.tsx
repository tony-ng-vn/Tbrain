import { ownerImportConfigured } from "@/lib/owner-import-config.mjs";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { cloudAuth } from "@/lib/cloud-auth.mjs";
import { pool } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function Agents() {
  const auth = cloudAuth();
  if (!auth.hosted) notFound();
  if (await auth.authorize(new Request("https://localhost/", { headers: await headers() }), pool)) redirect("/api/auth/login");
  const { rows } = await pool.query("select id,label,client_id,capture,created from tbrain_access.grants where not revoked order by created desc");
  return <main style={{ height:"100dvh", overflow:"auto", padding:32 }}>
    <section style={{ maxWidth:620, margin:"auto", lineHeight:1.6 }}>
      <Link href="/" style={{color:"inherit"}}>Back to Tbrain</Link>
      <h1>Agent access</h1>
      <p>Streamable HTTP endpoint</p>
      <code style={{overflowWrap:"anywhere"}}>{process.env.TBRAIN_ORIGIN}/api/mcp</code>
      <p>Each key can read your private stories and archive. Use one per trusted client.
        Keys stay active until revoked. Store them in the client secret settings.</p>
      <form action="/api/agents" method="post">
        <input name="label" required maxLength={80} aria-label="Agent name" placeholder="Agent name" style={{padding:10}} />
        {ownerImportConfigured(process.env) && <p><label><input name="access" type="checkbox" value="write" />
          Also allow this agent to save notes, mark tasks complete and archive conversations without further prompts.</label></p>}
        <button style={{padding:10}}>Create key</button>
      </form>
      <h2>Active connections</h2>
      {rows.length === 0 && <p>No agents connected.</p>}
      {rows.map(row => <form key={row.id} action="/api/agents" method="post" style={{marginBottom:16}}>
        <strong>{row.label}</strong> ({["read", row.capture ? "save" : row.client_id === null && "proposals"].filter(Boolean).join(", ")}) {row.created.toISOString().slice(0,10)}{" "}
        <button name="revoke" value={row.id}>Revoke</button>
      </form>)}
    </section>
  </main>;
}
