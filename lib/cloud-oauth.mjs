import { cloudAuth } from "./cloud-auth.mjs";
import { ownerImportConfigured } from "./owner-import-config.mjs";
import { createHash } from "node:crypto";
import { digest, randomToken, privateHeaders } from "./cloud-mcp.mjs";

// Public client IDs identify a configuration, not an authenticated application.
// Registration can only look up an existing callback. No caller supplies a label.
const agentClients = [
  ["codex", "Codex", "http://127.0.0.1:57841/callback"],
  ["claude-code", "Claude Code", "http://localhost:57842/callback"],
  ["cursor", "Cursor", "http://localhost:8787/callback"],
  ["droid", "Droid", "http://127.0.0.1:57843/callback"],
  ["gemini", "Gemini CLI", "http://localhost:57844/oauth/callback"],
  ["opencode", "OpenCode", "http://127.0.0.1:57845/callback"],
  ["claude-desktop", "Claude Desktop", "https://claude.ai/api/mcp/auth_callback"],
].map(([name,label,callback]) => ({id:"tbrain-"+name,label:label+" OAuth",callback}));

export function oauthClients(env = process.env) {
  try {
    const clients = JSON.parse(env.TBRAIN_OAUTH_CLIENTS || "[]");
    if (!Array.isArray(clients)) return [];
    const ids = new Set(), urls = new Set();
    for (const {id,label,callback} of clients) {
      const url = new URL(callback);
      if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(id) ||
          typeof label !== "string" || !/^[a-zA-Z0-9 ._-]{1,80}$/.test(label) ||
          url.protocol !== "https:" || url.origin + url.pathname !== callback ||
          /[*?#]/.test(callback) || ids.has(id) || urls.has(callback)) return [];
      ids.add(id);
      urls.add(callback);
    }
    if (env.TBRAIN_NATIVE_OAUTH !== "1") return clients;
    // Preserve existing client IDs and their refresh grants on overlap.
    const additions = agentClients.filter(c => !ids.has(c.id) && !urls.has(c.callback));
    return [...clients,...additions];
  } catch { return []; }
}
export function oauthClient(p) {
  const client = oauthClients().find(c => c.id === p.get("client_id"));
  const callback = p.get("redirect_uri");
  // Codex adds a random path component. Store the complete URI on the
  // one-use code so exchange cannot substitute another valid login path.
  if (client && agentClients.includes(client) && client.id === "tbrain-codex" &&
      callback?.startsWith(client.callback+"/") &&
      /^[-_a-zA-Z0-9]{12}$/.test(callback.slice(client.callback.length+1))) {
    return {...client,callback};
  }
  return client;
}
export const oauthResponse = (body,status=200) => Response.json(body,{status,headers:privateHeaders});
export const invalid = () => oauthResponse({error:"invalid_request"},400);
export function metadata(origin) {
  return { issuer:origin, authorization_endpoint:origin+"/oauth/authorize", token_endpoint:origin+"/oauth/token",
    registration_endpoint:origin+"/oauth/register", response_types_supported:["code"],
    token_endpoint_auth_methods_supported:["none"], authorization_response_iss_parameter_supported:true,
    scopes_supported:["read","write","offline_access"], code_challenge_methods_supported:["S256"],
    grant_types_supported:["authorization_code","refresh_token"] };
}
export function registration(input) {
  const urls = input?.redirect_uris;
  if (!Array.isArray(urls) || urls.length !== 1) return invalid();
  const registered = oauthClients().find(c => c.callback === urls[0]);
  if (!registered) return invalid();
  const {id:client,label,callback} = registered;
  return oauthResponse({client_id:client,client_name:label,redirect_uris:[callback],token_endpoint_auth_method:"none",
    grant_types:["authorization_code","refresh_token"],response_types:["code"]},201);
}
export function validRequest(p,origin) {
  const registered = oauthClient(p);
  return !!registered && p.get("redirect_uri")===registered.callback &&
    p.get("response_type")==="code" && p.get("resource")===origin+"/api/mcp" &&
    p.get("code_challenge_method")==="S256" && /^[-\w]{43}$/.test(p.get("code_challenge")||"") &&
    !!p.get("state") && (p.get("scope")||"").split(" ").every(s=>["","read","write","offline_access"].includes(s));
}
export function canSave(p,env=process.env) {
  if (!ownerImportConfigured(env)) return false;
  const scopes=(p.get("scope")||"").split(" ");
  // ChatGPT reconnects using the original read-only scope list. RFC 6749
  // section 3.3 requires exchange to return the scope the owner chose.
  return scopes.includes("write") || (p.get("client_id")==="tbrain-chatgpt" &&
    p.get("redirect_uri")==="https://chatgpt.com/connector_platform_oauth_redirect" &&
    scopes.includes("read") && scopes.includes("offline_access"));
}

export async function consent(request,db,env=process.env) {
  const origin=env.TBRAIN_ORIGIN;
  const p=new URL(request.url).searchParams;
  if (!origin || !validRequest(p,origin)) return invalid();
  const denial=await cloudAuth(env).authorize(request,db);
  if (denial) return denial;
  const access=(await request.formData().catch(()=>null))?.get("access");
  const save=access==="write";
  if (save ? !canSave(p,env) : access!=="read") return invalid();
  const {id:client,callback} = oauthClient(p);
  // The prefix is part of the stored digest. Adding it to an old code,
  // refresh token or access token cannot upgrade that credential.
  const code=(save?"w.":"")+randomToken();
  await db.query("with expired as (delete from tbrain_access.codes where expires<=now()) insert into tbrain_access.codes(digest,client_id,callback,challenge,capture) values ($1,$2,$3,$4,$5)",
    [digest(code),client,callback,p.get("code_challenge"),save]);
  const params=new URLSearchParams({code,state:p.get("state"),iss:origin});
  return new Response(null,{status:303,headers:{...privateHeaders,Location:callback+"?"+params}});
}
export async function exchange(db,p,origin) {
  const registered = oauthClient(p);
  if (!registered || p.get("resource")!==origin+"/api/mcp") return invalid();
  const {id:client,label,callback} = registered;
  const credential=p.get(p.get("grant_type")==="refresh_token"?"refresh_token":"code");
  if (!/^(?:w\.)?[-\w]{43}$/.test(credential||"")) return invalid();
  const prefix=credential.startsWith("w.")?"w.":"";
  const access_token=prefix+randomToken(), refresh_token=prefix+randomToken();
  const args=[digest(access_token),digest(refresh_token),client];
  let result;
  if (p.get("grant_type")==="authorization_code" && p.get("redirect_uri")===callback &&
    /^[-.\w~]{43,128}$/.test(p.get("code_verifier")||"")) {
    const challenge=createHash("sha256").update(p.get("code_verifier")).digest("base64url");
    result=await db.query(`with used as (
      delete from tbrain_access.codes where digest=$4 and client_id=$3 and callback=$5 and expires>now() and challenge=$6 returning capture
    ) insert into tbrain_access.grants(label,digest,refresh_digest,client_id,capture,expires)
      select $7, $1,$2,$3,capture,now()+interval '1 hour' from used`,
    [...args,digest(p.get("code")),callback,challenge,label]);
  } else if (p.get("grant_type")==="refresh_token") {
    result=await db.query(`update tbrain_access.grants set digest=$1,refresh_digest=$2,expires=now()+interval '1 hour'
      where client_id=$3 and refresh_digest=$4 and not revoked`,[...args,digest(p.get("refresh_token"))]);
  } else return invalid();
  return result.rowCount===1 ? oauthResponse({access_token,refresh_token,token_type:"Bearer",expires_in:3600,scope:prefix?"read write offline_access":"read offline_access"}) :
    oauthResponse({error:"invalid_grant"},400);
}

// A client can discard its own legacy key without obtaining an owner session.
// Never use a label, grant ID, cookie or refresh token to select a grant here.
export async function retireKey(request,db) {
  const key=request.headers.get("authorization")?.match(/^Bearer ((?:w\.)?[-\w]{43})$/i)?.[1];
  if (!key) return invalid();
  await db.query("update tbrain_access.grants set revoked=true where digest=$1 and client_id is null and not revoked",[digest(key)]);
  return new Response(null,{status:204,headers:privateHeaders});
}
