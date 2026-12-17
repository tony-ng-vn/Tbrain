import test from "node:test";
import assert from "node:assert/strict";
import { cloudAuth } from "../lib/cloud-auth.mjs";

const env = { VERCEL: "1", TBRAIN_ORIGIN: "https://private.example", TBRAIN_OWNER: "123",
  TBRAIN_SECRET: "x".repeat(48), GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret" };
const request = (path, headers = {}, method = "GET") => new Request(env.TBRAIN_ORIGIN + path, { headers, method });
test("hosted access fails closed and rejects forged or cross-origin writes", () => {
  assert.equal(cloudAuth({}).deny(request("/")), null);
  assert.equal(cloudAuth({ VERCEL: "1" }).deny(request("/")).status, 503);
  const auth = cloudAuth(env);
  const cookie = auth.session();
  assert.equal(auth.deny(request("/api/graph", {cookie})), null);
  assert.equal(auth.deny(request("/api/graph", {cookie: cookie + "1"})).status, 401);
  assert.equal(auth.deny(request("/api/nodes", {cookie}, "POST")).status, 403);
  assert.equal(auth.deny(request("/api/nodes", {cookie, origin: env.TBRAIN_ORIGIN}, "POST")), null);
  assert.equal(cloudAuth({...env, TBRAIN_OWNER:"234"}).deny(request("/", {cookie})).status, 401);
  assert.equal(auth.deny(request("/", {cookie:auth.session(0)})).status, 401);
});
test("GitHub return is bound to browser, verifier and numeric owner", async () => {
  const auth = cloudAuth(env);
  const start = auth.start();
  const cookie = start.headers.get("set-cookie").split(";")[0];
  const u = new URL(start.headers.get("location"));
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  const callback = request("/api/auth/callback?code=x&state="+u.searchParams.get("state"), {cookie});
  const mocked = id => async (url, init) => {
    if (url.includes("access_token")) {
      assert.ok(init.body.get("code_verifier"));
      return Response.json({access_token:"token"});
    }
    return Response.json({id});
  };
  assert.equal((await auth.finish(request("/?code=x&state=x",{cookie}),mocked(123))).status,403);
  assert.equal((await auth.finish(callback,mocked(456))).status,403);
  const ok = await auth.finish(callback,mocked(123));
  assert.equal(ok.status,303);
  assert.match(ok.headers.get("set-cookie"),/HttpOnly.*Secure/);
});

test("remote MCP checks the hashed key before discovery and isolates capture grants", async () => {
  const {remoteMcp, digest} = await import("../lib/cloud-mcp.mjs");
  const token = "a".repeat(43);
  let capture = false;
  const pool = {query:async (_, [hash])=>({rows:hash === digest(token)?[{capture}]:[]})};
  const invoke = (key, origin) => remoteMcp(new Request(env.TBRAIN_ORIGIN+"/api/mcp", {
    method:"POST", headers:{ Authorization:"Bearer "+key, "Content-Type":"application/json",
      Accept:"application/json, text/event-stream", ...(origin && {origin})},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list",params:{}})
  }), pool, {...env, TBRAIN_ALLOW_CAPTURE:"1"});
  assert.equal((await invoke("x".repeat(43))).status,401);
  assert.equal((await invoke(token,"https://other.example")).status,401);
  for (capture of [false,true]) {
    const tools = (await (await invoke(token)).json()).result.tools.map(tool=>tool.name);
    assert.ok(tools.includes("recall") && tools.includes("search_archive"));
    assert.equal(tools.includes("archive_day"),capture);
    assert.ok(!tools.includes("remember") && !tools.includes("mark_complete"));
  }
});

test("ChatGPT exchange binds the callback, resource and verifier, rejects reuse, and rotates refresh tokens", async t => {
  const { callback, registration, validRequest, approve, exchange } = await import("../lib/cloud-oauth.mjs");
  const { randomToken } = await import("../lib/cloud-mcp.mjs");
  const { createHash } = await import("node:crypto");
  const { createTbrainTestDatabase } = await import("./helpers/tbrain-database.mjs");
  const { readFile } = await import("node:fs/promises");
  const { client,close } = await createTbrainTestDatabase();
  t.after(close);
  const sql = await readFile("scripts/cloud-access.sql","utf8");
  await client.query(sql.split("grant usage")[0]+"commit;");
  const verifier = randomToken();
  const origin = env.TBRAIN_ORIGIN;
  const registrationResult = await registration({redirect_uris:[callback]}).json();
  const p = new URLSearchParams({client_id:registrationResult.client_id,redirect_uri:callback,resource:origin+"/api/mcp",
    response_type:"code",state:"test",code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")});
  assert.ok(validRequest(p,origin));
  assert.ok(!validRequest(p,"https://other.example"));
  assert.equal(registration({redirect_uris:[callback+"/extra"]}).status,400);
  const redirect = new URL((await approve(client,p,origin)).headers.get("location"));
  assert.equal(redirect.searchParams.get("iss"),origin);
  p.set("code",redirect.searchParams.get("code"));
  p.set("grant_type","authorization_code");
  p.set("code_verifier",randomToken());
  assert.equal((await exchange(client,p,origin)).status,400);
  p.set("code_verifier",verifier);
  const tokens = await (await exchange(client,p,origin)).json();
  assert.ok(tokens.access_token);
  assert.equal((await exchange(client,p,origin)).status,400);
  p.set("grant_type","refresh_token");
  p.set("refresh_token",tokens.refresh_token);
  const next = await (await exchange(client,p,origin)).json();
  assert.ok(next.access_token && next.access_token !== tokens.access_token);
  assert.equal((await exchange(client,p,origin)).status,400);
  await client.query("update tbrain_access.grants set revoked=true");
  p.set("refresh_token",next.refresh_token);
  assert.equal((await exchange(client,p,origin)).status,400);
});
