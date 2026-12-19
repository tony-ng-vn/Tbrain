import { createHash } from "node:crypto";
import { digest, randomToken, privateHeaders } from "./cloud-mcp.mjs";

// Only operator-configured HTTPS callbacks are eligible. Registration cannot add one.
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
    return clients;
  } catch { return []; }
}
export const oauthClient = p => oauthClients().find(c => c.id === p.get("client_id"));
export const oauthResponse = (body,status=200) => Response.json(body,{status,headers:privateHeaders});
export const invalid = () => oauthResponse({error:"invalid_request"},400);
export function metadata(origin) {
  return { issuer:origin, authorization_endpoint:origin+"/oauth/authorize", token_endpoint:origin+"/oauth/token",
    registration_endpoint:origin+"/oauth/register", response_types_supported:["code"],
    token_endpoint_auth_methods_supported:["none"], authorization_response_iss_parameter_supported:true,
    scopes_supported:["read","offline_access"], code_challenge_methods_supported:["S256"],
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
    !!p.get("state") && (p.get("scope")||"").split(" ").every(s=>["","read","offline_access"].includes(s));
}
export async function approve(db,p,origin) {
  if (!validRequest(p,origin)) return invalid();
  const {id:client,callback} = oauthClient(p);
  const code=randomToken();
  await db.query("with expired as (delete from tbrain_access.codes where expires<=now()) insert into tbrain_access.codes(digest,client_id,callback,challenge,capture) values ($1,$2,$3,$4,false)",
    [digest(code),client,callback,p.get("code_challenge")]);
  const params=new URLSearchParams({code,state:p.get("state"),iss:origin});
  // Consent is submitted using fetch. Return the registered callback to the
  // page for top-level navigation, without forwarding the passkey request.
  return new Response(null,{status:204,headers:{...privateHeaders,"X-Tbrain-OAuth-Return":callback+"?"+params}});
}
export async function exchange(db,p,origin) {
  const registered = oauthClient(p);
  if (!registered || p.get("resource")!==origin+"/api/mcp") return invalid();
  const {id:client,label,callback} = registered;
  const access_token=randomToken(), refresh_token=randomToken();
  const args=[digest(access_token),digest(refresh_token),client];
  let result;
  if (p.get("grant_type")==="authorization_code" && p.get("redirect_uri")===callback &&
    /^[-.\w~]{43,128}$/.test(p.get("code_verifier")||"") && /^[-\w]{43}$/.test(p.get("code")||"")) {
    const challenge=createHash("sha256").update(p.get("code_verifier")).digest("base64url");
    result=await db.query(`with used as (
      delete from tbrain_access.codes where digest=$4 and client_id=$3 and callback=$5 and expires>now() and challenge=$6 returning capture
    ) insert into tbrain_access.grants(label,digest,refresh_digest,client_id,capture,expires)
      select $7, $1,$2,$3,capture,now()+interval '1 hour' from used`,
    [...args,digest(p.get("code")),callback,challenge,label]);
  } else if (p.get("grant_type")==="refresh_token" && /^[-\w]{43}$/.test(p.get("refresh_token")||"")) {
    result=await db.query(`update tbrain_access.grants set digest=$1,refresh_digest=$2,expires=now()+interval '1 hour'
      where client_id=$3 and refresh_digest=$4 and not revoked`,[...args,digest(p.get("refresh_token"))]);
  } else return invalid();
  return result.rowCount===1 ? oauthResponse({access_token,refresh_token,token_type:"Bearer",expires_in:3600,scope:"read offline_access"}) :
    oauthResponse({error:"invalid_grant"},400);
}
