import { pool } from "@/lib/db";
import { cloudAuth } from "@/lib/cloud-auth.mjs";
import { canSave, consent, exchange, invalid, oauthClient, registration, retireKey, validRequest } from "@/lib/cloud-oauth.mjs";

export async function GET(request: Request) {
  const origin = process.env.TBRAIN_ORIGIN;
  const url = new URL(request.url);
  if (!origin || url.pathname !== "/oauth/authorize" || !validRequest(url.searchParams, origin)) return invalid();
  if (await cloudAuth().authorize(request, pool)) {
    const response = cloudAuth().start();
    // Keep the original query in a host-only cookie and return to consent after sign-in.
    if (url.search.length > 3000) return invalid();
    response.headers.append("Set-Cookie", "__Host-tbrain-return=" + encodeURIComponent(url.search) +
      "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600");
    return response;
  }
  const {label,callback} = oauthClient(url.searchParams);
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="referrer" content="same-origin"><meta name="viewport" content="width=device-width">
    <title>Connect ${label} to Tbrain</title><main style="max-width:34rem;margin:15vh auto;font:18px/1.5 system-ui;padding:1rem">
    <h1>Connect ${label}?</h1>
    ${callback.startsWith("http://") ? `<p>Only continue if you just started this sign-in on this computer.
    The app name is unverified. Check the return address: <code>${callback}</code></p>` : ""}
    <p>${label} will be able to read your private stories, reminders and archive.
    You can revoke access under Agents.</p>
    <form method="post">
    ${canSave(url.searchParams) ? `<p>${url.searchParams.get("scope")?.split(" ").includes("write") ? "" : "ChatGPT requested read access. You can also grant save access. "}With save access this app can append notes, mark tasks complete and archive conversations without further Tbrain prompts. Only allow apps you trust.</p>
    <button name="access" value="write" style="padding:12px">Allow read and save</button>` : ""}
    <button name="access" value="read" style="padding:12px">Allow read only</button> <a href="/">Cancel</a></form></main></html>`,
  { headers: { "Referrer-Policy":"same-origin", "Cache-Control":"private, no-store", "Content-Type":"text/html; charset=utf-8",
    "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" } });
}

export async function POST(request: Request) {
  const origin = process.env.TBRAIN_ORIGIN;
  if (!origin) return invalid();
  const url = new URL(request.url);
  if (url.pathname === "/oauth/authorize") {
    return consent(request,pool);
  }
  if (url.pathname === "/oauth/retire-key") return retireKey(request,pool);
  if (url.pathname === "/oauth/register") return registration(await request.json().catch(() => null));
  if (url.pathname === "/oauth/token") return exchange(pool, new URLSearchParams(await request.text()), origin);
  return invalid();
}
