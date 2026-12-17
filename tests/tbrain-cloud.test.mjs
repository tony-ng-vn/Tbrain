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
