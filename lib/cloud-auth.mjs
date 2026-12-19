import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";

const sessionName = "__Host-tbrain";
const flow = "__Host-tbrain-flow";
const cookie = (pair, seconds) => pair + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + seconds;
const read = (req, key) => req.headers.get("cookie")?.split(/; */).find(s => s.startsWith(key + "="))?.slice(key.length + 1);
const fingerprint = token => createHash("sha256").update(token).digest("hex");
export const sessionDigest = req => fingerprint(read(req, sessionName) ?? "");
const privateHeaders = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
function redirect(url, pair, seconds) {
  return new Response(null, {status:303, headers:{...privateHeaders, Location:url, "Set-Cookie":cookie(pair, seconds)}});
}
export function cloudAuth(env = process.env) {
  const origin = env.TBRAIN_ORIGIN;
  const hosted = !!(env.VERCEL || origin || env.VERCEL_ENV);
  const ready = hosted && /^https:\/\/[a-z0-9.-]+$/.test(origin ?? "") &&
    /^\d+$/.test(env.TBRAIN_OWNER ?? "") && env.TBRAIN_SECRET?.length >= 32 &&
    env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET;
  const mac = value => createHmac("sha256", env.TBRAIN_SECRET)
    .update(JSON.stringify([origin, env.TBRAIN_OWNER, value])).digest("base64url");
  function session(now = Date.now()) {
    const exp = now + 86400000;
    const id = exp + "." + randomBytes(24).toString("base64url");
    return sessionName + "=" + id + "." + mac("session:"+id);
  }
  function deny(req) {
    if (!hosted) return null;
    if (!ready) return new Response("Private service unavailable", {status:503});
    const value = read(req, sessionName) ?? "";
    const [exp, nonce, signature] = value.split(".");
    if (!/^\d{13}\.[-\w]{32}\.[-\w]{43}$/.test(value) ||
      Number(exp) <= Date.now() || !timingSafeEqual(Buffer.from(signature), Buffer.from(mac("session:"+exp+"."+nonce)))) {
      return new Response("Sign in required", {status:401,headers:privateHeaders});
    }
    if (!["GET","HEAD"].includes(req.method) && req.headers.get("origin") !== origin)
      return new Response("Origin denied", {status:403});
    return null;
  }
  async function authorize(req, db) {
    const denial = deny(req);
    if (denial || !hosted) return denial;
    const hash = sessionDigest(req);
    const result = await db.query("select 1 from tbrain_access.sessions where digest=$1 and expires>now()", [hash]);
    return result.rowCount === 1 ? null : new Response("Sign in required", {status:401,headers:privateHeaders});
  }
  async function logout(req, db) {
    const denial = deny(req);
    if (denial || !hosted) return denial ?? new Response(null,{status:404});
    await db.query("delete from tbrain_access.sessions where digest=$1", [fingerprint(read(req, sessionName))]);
    const response = redirect(origin+"/",sessionName+"=",0);
    response.headers.set("Clear-Site-Data", '"cache", "storage"');
    return response;
  }
  const redirect_uri = origin + "/api/auth/callback";
  function start(destination = "") {
    if (!ready) return new Response("Sign-in unavailable",{status:503});
    const verifier = randomBytes(32).toString("base64url");
    const params = new URLSearchParams({ client_id:env.GITHUB_CLIENT_ID, redirect_uri,
      state:mac("login:"+verifier), code_challenge_method:"S256",
      code_challenge:createHash("sha256").update(verifier).digest("base64url") });
    const response = redirect("https://github.com/login/oauth/authorize?"+params, flow+"="+verifier, 600);
    if (destination === "/passkey") response.headers.append("Set-Cookie", cookie("__Host-tbrain-return=/passkey",600));
    return response;
  }
  async function finish(req, send = fetch, db) {
    const reject = () => new Response("Sign-in denied", {status:403,headers:privateHeaders});
    const verifier = read(req, flow);
    const params = new URL(req.url).searchParams;
    const code = params.get("code");
    if (!ready || !code || !verifier || params.get("state") !== mac("login:"+verifier)) return reject();
    try {
      const token = await send("https://github.com/login/oauth/access_token", {
        method:"POST", cache:"no-store", redirect:"error", headers:{Accept:"application/json"},
        body:new URLSearchParams({client_id:env.GITHUB_CLIENT_ID, client_secret:env.GITHUB_CLIENT_SECRET,
          code, redirect_uri, code_verifier:verifier}) });
      const access = token.ok && (await token.json()).access_token;
      if (!access) return reject();
      const user = await send("https://api.github.com/user", {cache:"no-store",redirect:"error",
        headers:{Authorization:"Bearer "+access,"User-Agent":"Tbrain"}});
      if (!user.ok || String((await user.json()).id) !== env.TBRAIN_OWNER) return reject();
      const query = decodeURIComponent(read(req, "__Host-tbrain-return") || "");
      const target = query === "/passkey" ? query : query.startsWith("?") ? "/oauth/authorize" + query : "/";
      const pair = session();
      const hash = fingerprint(pair.slice(sessionName.length + 1));
      await db.query("with expired as (delete from tbrain_access.sessions where expires<=now()) insert into tbrain_access.sessions(digest) values($1)", [hash]);
      const response = redirect(origin + target, pair, 86400);
      response.headers.append("Set-Cookie", cookie("__Host-tbrain-return=",0));
      response.headers.append("Set-Cookie", cookie(flow+"=",0));
      return response;
    } catch { return reject(); }
  }
  return { hosted, deny, authorize, session, start, finish, logout };
}
