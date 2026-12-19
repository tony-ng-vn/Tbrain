import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cloudAuth } from "@/lib/cloud-auth.mjs";
import { ownerImportConfigured } from "@/lib/owner-import-config.mjs";
import { pool } from "@/lib/db";
import { tbrainRuntimeConfig } from "@/scripts/lib/tbrain-config.mjs";
import ArchiveFile from "./ArchiveFile";

export const dynamic = "force-dynamic";

export default async function Archive() {
  const auth = cloudAuth();
  if (!auth.hosted) notFound();
  if (await auth.authorize(new Request("https://localhost/", {headers:await headers()}),pool))
    redirect("/api/auth/login");
  const {allowedSourceIds} = tbrainRuntimeConfig();
  const {rows} = await pool.query("select id,kind,label from public.sources where id=any($1::uuid[]) order by label",[allowedSourceIds]);
  return <main style={{height:"100dvh",overflow:"auto",padding:"32px 20px"}}>
    <section style={{maxWidth:720,margin:"auto",lineHeight:1.55}}>
      <Link href="/" style={{color:"inherit"}}>Return to Tbrain</Link>
      <h1>Review an archive</h1>
      <p>Choose a transfer JSON or a UTF-8 text or Markdown backup.
        The entire file will be included. Remove anything private you do not want to share before continuing.</p>
      <ArchiveFile sources={rows} enabled={ownerImportConfigured(process.env) && rows.length>0}/>
    </section>
  </main>;
}
