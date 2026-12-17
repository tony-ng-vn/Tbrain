import test from "node:test";
import assert from "node:assert/strict";
import { cloudAuth } from "../lib/cloud-auth.mjs";
import { env, request } from "./helpers/cloud.mjs";

test("hosted access fails closed and rejects forged or cross-origin writes", async () => {
  assert.equal(cloudAuth({}).deny(request("/")), null);
  assert.equal(cloudAuth({ VERCEL: "1" }).deny(request("/")).status, 503);
  assert.equal(cloudAuth({ VERCEL: "1" }).start().status, 503);
  const auth = cloudAuth(env);
  const cookie = auth.session();
  assert.equal(auth.deny(request("/api/graph", {cookie})), null);
  assert.equal(auth.deny(request("/api/graph", {cookie: cookie + "1"})).status, 401);
  for (const origin of [undefined, "null", "http://private.example", "https://private.example:444",
    "https://private.example.attacker.test", "https://private.example/"]) {
    const headers = origin === undefined ? { cookie } : { cookie, origin };
    const write = request("/api/nodes", headers, "POST");
    assert.equal(auth.deny(write).status, 403, String(origin));
    assert.equal((await auth.logout(request("/api/auth/logout", headers, "POST"), null)).status, 403);
    assert.equal((await auth.authorize(write, null)).status, 403, String(origin));
  }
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
  const db = { query: async () => ({ rowCount: 1 }) };
  const unavailable = async () => new Response(null, { status: 503 });
  for (const [req, send] of [
    [request("/?code=x&state=x", { cookie }), mocked(123)],
    [request("/?code=x"), mocked(123)],
    [callback, mocked(456)],
    [callback, unavailable],
    [callback, url => url.endsWith("/user") ? unavailable() : Response.json({ access_token: "token" })],
  ]) {
    assert.equal((await auth.finish(req, send, db)).status, 403);
  }
  const ok = await auth.finish(callback, mocked(123), db);
  assert.equal(ok.status,303);
  assert.match(ok.headers.get("set-cookie"),/HttpOnly.*Secure/);
});

test("browser forms retain Origin for same-site POSTs without external referrers", async () => {
  const {default: config} = await import("../next.config.mjs");
  const [{headers}] = await config.headers();
  assert.equal(headers.find(h => h.key === "Referrer-Policy").value, "same-origin");
  const auth = cloudAuth(env);
  assert.equal(auth.deny(request("/api/auth/logout", {cookie:auth.session(), origin:"null"}, "POST")).status, 403);
});
