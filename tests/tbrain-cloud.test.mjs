import test from "node:test";
import assert from "node:assert/strict";
import { cloudAuth } from "../lib/cloud-auth.mjs";
import { env, request } from "./helpers/cloud.mjs";

function listTools(key, origin) {
  return new Request(env.TBRAIN_ORIGIN+"/api/mcp", {
    method:"POST", headers:{ Authorization:"Bearer "+key, "Content-Type":"application/json",
      Accept:"application/json, text/event-stream", ...(origin && {origin})},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list",params:{}})
  });
}

test("remote MCP checks the hashed key before discovery and isolates capture grants", async () => {
  const {remoteMcp, digest} = await import("../lib/cloud-mcp.mjs");
  const token = "a".repeat(43);
  let capture = false;
  const pool = {query:async (_, [hash])=>({rows:hash === digest(token)?[{capture}]:[]})};
  const invoke = (key, origin) => remoteMcp(listTools(key, origin), pool, {...env, TBRAIN_ALLOW_CAPTURE:"1"});
  assert.equal((await invoke("x".repeat(43))).status,401);
  assert.equal((await invoke(token,"https://other.example")).status,401);
  for (capture of [false,true]) {
    const tools = (await (await invoke(token)).json()).result.tools.map(tool=>tool.name);
    assert.ok(tools.includes("recall") && tools.includes("search_archive") && tools.includes("explore_archive"));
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

test("cloud search retains approved story text", async t => {
  const { isolatedDatabase } = await import("./helpers/tbrain-database.mjs");
  const { searchStories } = await import("../lib/cloud-search.mjs");
  const { client } = await isolatedDatabase(t);
  await client.query("set search_path=brain_dev,public");
  await client.query("insert into nodes(type,title,raw,body) values ('note','Canoe','  Canoe! ','Canoe')");
  assert.match((await searchStories(client,"canoe")).reply,/Canoe/);
  assert.deepEqual((await searchStories(client,"zzz")).drafts,[]);
});

test("hosted import requires an allowed source and valid packet before storage", async () => {
  const { importPacket } = await import("../lib/cloud-import.mjs");
  const source_id = "11111111-1111-4111-8111-111111111111";
  const config = {TBRAIN_ALLOWED_SOURCE_IDS:source_id,TBRAIN_ALLOW_CAPTURE:"1"};
  assert.equal((await importPacket(null,{source_id},{})).status,403);
  assert.equal((await importPacket(null,{},config)).status,403);
  assert.equal((await importPacket(null,{source_id},config)).status,400);
});

test("only dedicated agent keys can propose memory changes", async () => {
  const { remoteMcp } = await import("../lib/cloud-mcp.mjs");
  for (const [grant,enabled] of [[{},false],[{memory_write:false,client_id:null},true],[{memory_write:true,client_id:"chatgpt"},false],[{memory_write:true,client_id:null},true]]) {
    const pool = {query:async()=>({rows:[grant]})};
    const response = await remoteMcp(listTools("b".repeat(43)), pool, env);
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

test("hosted bearer requests can only propose, even with legacy write permission", async () => {
  const {remoteMcp} = await import("../lib/cloud-mcp.mjs");
  const pool = {query:async()=>({rows:[{client_id:null,memory_write:true,capture:false}]})};
  const request = listTools("a".repeat(43));
  const response = await remoteMcp(new Request(request.url,{method:"POST",headers:request.headers,
    body:JSON.stringify({jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"remember",
      arguments:{raw:"remember this synthetic test", approved:true}}})}),pool,env);
  const result = (await response.json()).result.structuredContent;
  assert.equal(result?.state,"approval_required");
  assert.ok(result.review_url.startsWith(env.TBRAIN_ORIGIN+"/approve?"));
  assert.ok(!result.review_url.includes("synthetic"));
});

test("owner review binds action, grant, session, content and expiry with idempotent writes",async t=>{
  const {proposals,review}=await import("../lib/approval.mjs");
  const {isolatedDatabase}=await import("./helpers/tbrain-database.mjs");
  const {client}=await isolatedDatabase(t);
  await client.query(`create schema tbrain_access;
    create table tbrain_access.sessions(digest text,expires timestamptz);
    create table tbrain_access.grants(label text,digest text,revoked bool,expires timestamptz,client_id text);
    insert into tbrain_access.grants values('Test','key',false,'infinity',null)`);
  const pool={query:client.query.bind(client),connect:async()=>({query:client.query.bind(client),release(){}})};
  const {digest}=await import("../lib/cloud-mcp.mjs");
  const auth=cloudAuth(env);
  const cookie=auth.session(), other=auth.session();
  for(const session of [cookie,other]) await client.query("insert into tbrain_access.sessions values($1,'infinity')",[digest(session.split("=")[1])]);
  const headers={cookie,origin:env.TBRAIN_ORIGIN};
  const send=(url,body,h=headers)=>review(new Request(url,{method:body?"POST":"GET",body,headers:h}),pool,{...env,BRAIN_SCHEMA:"brain_dev"});
  const proof=async url=>{
    const html=await (await send(url)).text();
    assert.ok(!html.includes("<script>"));
    return "approve="+html.match(/name="approve" value="([a-f0-9]+)"/)[1];
  };
  const agent=proposals(env,"key");
  const raw="remember <script>synthetic</script>";
  const url=agent.remember({raw}).review_url;
  assert.equal((await send(url,"approve=yes",{authorization:"Bearer key"})).status,401);
  assert.equal((await send(url+"a")).status,410);
  const ok=await proof(url);
  assert.equal((await send(url,ok,{...headers,cookie:other})).status,403);
  assert.equal((await send(url,ok,{cookie,origin:"https://other.example"})).status,403);
  assert.equal((await send(agent.remember({raw:raw+"2"}).review_url,ok)).status,403);
  assert.equal((await client.query("select id from brain_dev.nodes")).rowCount,0);
  for(let i=0;i<2;i++) assert.equal((await send(url,ok)).status,200);
  const nodes=await client.query("select id,raw from brain_dev.nodes");
  assert.equal(nodes.rowCount,1);
  assert.equal(nodes.rows[0].raw,raw);
  const finish=agent.markComplete({raw:"mark this complete",nodeIds:[nodes.rows[0].id]}).review_url;
  const approve=await proof(finish);
  assert.equal((await send(finish,ok)).status,403);
  assert.equal((await client.query("select * from brain_dev.node_temporal_events")).rowCount,0);
  for(let i=0;i<2;i++) assert.equal((await send(finish,approve)).status,200);
  assert.equal((await client.query("select * from brain_dev.node_temporal_events")).rowCount,1);
  await client.query("update tbrain_access.grants set revoked=true");
  assert.equal((await send(finish,approve)).status,403);
  t.mock.method(Date,"now",()=>new Date().getTime()+16*60000);
  assert.equal((await send(url,ok)).status,410);
});
