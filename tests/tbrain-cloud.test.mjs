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
  const ok = await auth.finish(callback,mocked(123),{query:async()=>({rowCount:1})});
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
  const callback = "https://client.example.test/return";
  const original = process.env.TBRAIN_OAUTH_CLIENTS;
  t.after(() => {
    if (original === undefined) delete process.env.TBRAIN_OAUTH_CLIENTS;
    else process.env.TBRAIN_OAUTH_CLIENTS = original;
  });
  process.env.TBRAIN_OAUTH_CLIENTS = JSON.stringify([{id:"test",label:"Client",callback}]);
  const { registration, validRequest, approve, exchange } = await import("../lib/cloud-oauth.mjs");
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

test("cloud search retains approved story text and finds vector neighbors without a model", async t => {
  const { isolatedDatabase } = await import("./helpers/tbrain-database.mjs");
  const { relatedEvidence, searchStories } = await import("../lib/cloud-search.mjs");
  const { client } = await isolatedDatabase(t);
  await client.query("set search_path=brain_dev,public");
  await client.query("insert into nodes(type,title,raw,body) values ('note','Canoe','  Canoe! ','Canoe')");
  assert.match((await searchStories(client,"canoe")).reply,/Canoe/);
  assert.deepEqual((await searchStories(client,"zzz")).drafts,[]);
  const rows = (await client.query(`with s as (insert into sources(kind,label) values('claude_code_session','fixture') returning id),
    ep as (insert into episodes(source_id,source_locator,raw) select id,'test','one two three' from s returning id)
    insert into evidence(episode_id,quote,start_offset,end_offset,speaker,embedding)
    select ep.id,word,i,i+3,'tony',case when i<8 then array_fill(0.1::real,array[768])::vector end
    from ep cross join (values ('one',0),('two',4),('new',8)) pairs(word,i) returning id,quote`)).rows;
  const id = word => rows.find(r=>r.quote===word).id;
  assert.equal((await relatedEvidence(client,id("new"))).state,"unindexed");
  const neighbors = await relatedEvidence(client,id("one"));
  assert.equal(neighbors.hits.length,1);
  assert.equal(neighbors.hits[0].id,id("two"));
});

test("hosted import requires an allowed source and valid packet before storage", async () => {
  const { importPacket } = await import("../lib/cloud-import.mjs");
  const source_id = "11111111-1111-4111-8111-111111111111";
  const config = {TBRAIN_ALLOWED_SOURCE_IDS:source_id,TBRAIN_ALLOW_CAPTURE:"1"};
  assert.equal((await importPacket(null,{source_id},{})).status,403);
  assert.equal((await importPacket(null,{},config)).status,403);
  assert.equal((await importPacket(null,{source_id},config)).status,400);
});

test("only a dedicated agent key can enable explicitly approved writes", async () => {
  const { remoteMcp } = await import("../lib/cloud-mcp.mjs");
  for (const [grant,enabled] of [[{},false],[{memory_write:true,client_id:"chatgpt"},false],[{memory_write:true,client_id:null},true]]) {
    const pool = {query:async()=>({rows:[grant]})};
    const response = await remoteMcp(new Request(env.TBRAIN_ORIGIN+"/api/mcp",{
      method:"POST",headers:{Authorization:"Bearer "+"b".repeat(43),"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list",params:{}})
    }),pool,env);
    const names=(await response.json()).result.tools.map(tool=>tool.name);
    for (const name of ["remember","mark_complete"]) assert.equal(names.includes(name),enabled);
    assert.ok(!names.includes("archive_day"));
  }
});

test("a signed cookie also needs a live session, and logout revokes its copy", async t => {
  const { isolatedDatabase } = await import("./helpers/tbrain-database.mjs");
  const { readFile } = await import("node:fs/promises");
  const { client } = await isolatedDatabase(t);
  await client.query("create schema tbrain_access");
  const sql = await readFile("scripts/cloud-sessions.sql","utf8");
  await client.query(sql.split("grant select")[0]+"commit;");
  const auth = cloudAuth(env);
  const req = request("/api/graph",{cookie:auth.session()});
  assert.equal((await auth.authorize(req,client)).status,401);
  const start = auth.start();
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const callback = request("/api/auth/callback?code=x&state="+state,{cookie:start.headers.get("set-cookie").split(";")[0]});
  const ok = await auth.finish(callback,async url=>Response.json(url.includes("access_token")?{access_token:"t"}:{id:123}),client);
  const cookie = ok.headers.get("set-cookie").split(";")[0];
  const read = request("/api/graph",{cookie});
  assert.equal(await auth.authorize(read,client),null);
  await auth.logout(request("/api/auth/logout",{cookie,origin:env.TBRAIN_ORIGIN},"POST"),client);
  assert.equal((await auth.authorize(read,client)).status,401);
});

test("redirects must match one configured HTTPS client exactly", async () => {
  const { oauthClients } = await import("../lib/cloud-oauth.mjs");
  assert.deepEqual(oauthClients({}),[]);
  for (const callback of ["http://example.test/cb","https://example.test/*","https://a@example.test/cb","https://:test@example.test/cb","https://example.test/cb#bad"]) {
    assert.deepEqual(oauthClients({TBRAIN_OAUTH_CLIENTS:JSON.stringify([{id:"one",label:"Test",callback}])}),[]);
  }
  const good = {id:"one",label:"Test",callback:"https://app.example.test/auth"};
  assert.deepEqual(oauthClients({TBRAIN_OAUTH_CLIENTS:JSON.stringify([good])}),[good]);
  assert.deepEqual(oauthClients({TBRAIN_OAUTH_CLIENTS:JSON.stringify([good,good])}),[]);
});

test("browser forms retain Origin for same-site POSTs without external referrers", async () => {
  const {default: config} = await import("../next.config.mjs");
  const [{headers}] = await config.headers();
  assert.equal(headers.find(h => h.key === "Referrer-Policy").value, "same-origin");
  const auth = cloudAuth(env);
  assert.equal(auth.deny(request("/api/auth/logout", {cookie:auth.session(), origin:"null"}, "POST")).status, 403);
});
