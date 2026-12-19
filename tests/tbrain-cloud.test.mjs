import test from "node:test";
import assert from "node:assert/strict";
import { cloudAuth } from "../lib/cloud-auth.mjs";
import { createAccessTables, env, request } from "./helpers/cloud.mjs";

function listTools(key, origin) {
  return new Request(env.TBRAIN_ORIGIN+"/api/mcp", {
    method:"POST", headers:{ Authorization:"Bearer "+key, "Content-Type":"application/json",
      Accept:"application/json, text/event-stream", ...(origin && {origin})},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list",params:{}})
  });
}

test("only dedicated legacy keys can propose and no legacy flag enables direct capture", async () => {
  const {remoteMcp, digest} = await import("../lib/cloud-mcp.mjs");
  const token = "a".repeat(43);
  const config = {...env, TBRAIN_ALLOW_CAPTURE:"1", TBRAIN_WRITER_ORIGIN:"https://writer.example",
    TBRAIN_ALLOWED_SOURCE_IDS:"11111111-1111-4111-8111-111111111111"};
  let grant = {};
  const pool = {query:async (_, [hash])=>({rows:hash === digest(token)?[grant]:[]})};
  const invoke = (key, origin) => remoteMcp(listTools(key, origin), pool, config);
  assert.equal((await invoke("x".repeat(43))).status,401);
  assert.equal((await invoke(token,"https://other.example")).status,401);
  for (grant of [{}, {client_id:"chatgpt",capture:true,memory_write:true},
    {client_id:null,memory_write:false}, {client_id:null,memory_write:true,capture:true}]) {
    const tools = (await (await invoke(token)).json()).result.tools.map(tool=>tool.name);
    assert.ok(!tools.includes("archive_day"));
    for (const name of ["remember","mark_complete"]) assert.equal(tools.includes(name),grant.client_id===null,name);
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
  const { registration, validRequest, exchange } = await import("../lib/cloud-oauth.mjs");
  const { randomToken } = await import("../lib/cloud-mcp.mjs");
  const { createHash } = await import("node:crypto");
  const { client,pool,headers }=await sessionSetup(t);
  const verifier = randomToken();
  const origin = env.TBRAIN_ORIGIN;
  const registrationResult = await registration({redirect_uris:[callback]}).json();
  const p = new URLSearchParams({client_id:registrationResult.client_id,redirect_uri:callback,resource:origin+"/api/mcp",
    response_type:"code",state:"test",code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")});
  assert.ok(validRequest(p,origin));
  assert.ok(!validRequest(p,"https://other.example"));
  assert.equal(registration({redirect_uris:[callback+"/extra"]}).status,400);
  const {consent}=await import("../lib/cloud-oauth.mjs");
  const config={...env,TBRAIN_ALLOW_CAPTURE:"1",TBRAIN_WRITER_ORIGIN:"https://writer.example",
    TBRAIN_ALLOWED_SOURCE_IDS:"11111111-1111-4111-8111-111111111111"};
  const submit=(access,h=headers)=>consent(new Request(origin+"/oauth/authorize?"+p,{
    method:"POST",headers:h,body:new URLSearchParams({access})}),pool,config);
  assert.equal((await submit("write",{})).status,401);
  assert.equal((await submit("write",{...headers,origin:"https://other.example"})).status,403);
  assert.equal((await submit("unknown")).status,400);
  assert.equal((await submit("write")).status,400);
  const read=await submit("read");
  const readArgs=new URLSearchParams(p);
  readArgs.set("code",new URL(read.headers.get("location")).searchParams.get("code"));
  readArgs.set("grant_type","authorization_code");
  readArgs.set("code_verifier",verifier);
  const legacy=await (await exchange(client,readArgs,origin)).json();
  assert.equal(legacy.scope,"read offline_access");
  assert.ok(legacy.access_token);
  p.set("scope","read offline_access");
  p.set("client_id","tbrain-chatgpt");
  process.env.TBRAIN_OAUTH_CLIENTS=JSON.stringify([{id:"tbrain-chatgpt",label:"ChatGPT",callback}]);
  assert.equal((await submit("write")).status,400);
  const chatCallback="https://chatgpt.com/connector_platform_oauth_redirect";
  process.env.TBRAIN_OAUTH_CLIENTS=JSON.stringify([{id:"tbrain-chatgpt",label:"ChatGPT",callback:chatCallback}]);
  p.set("redirect_uri",chatCallback);
  const response=await submit("write");
  assert.equal(response.status,303);
  const redirect=new URL(response.headers.get("location"));
  assert.equal(redirect.origin+redirect.pathname,chatCallback);
  assert.equal(redirect.searchParams.get("state"),"test");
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
  const {remoteMcp}=await import("../lib/cloud-mcp.mjs");
  assert.equal((await remoteMcp(listTools(tokens.access_token),pool,env)).status,401);
  const names=(await (await remoteMcp(listTools(next.access_token),pool,config)).json()).result.tools.map(tool=>tool.name);
  assert.ok(names.includes("prepare_capture") && names.includes("read_receipt") && names.includes("archive_day") && names.includes("remember"));
  assert.equal(next.scope,"read write offline_access");
  const {commitAgent}=await import("../lib/agent-write.mjs");
  const input={action:"remember",input:{raw:"Remember this synthetic note",requestId:crypto.randomUUID()}};
  const save=token=>commitAgent(pool,"brain_dev",token,input,{allowCapture:true});
  await assert.rejects(save(legacy.access_token));
  await assert.rejects(save("w."+legacy.access_token));
  await assert.rejects(save(tokens.access_token));
  assert.equal((await save(next.access_token)).replayed,false);
  assert.equal((await save(next.access_token)).replayed,true);
  assert.equal((await exchange(client,p,origin)).status,400);
  await client.query("update tbrain_access.grants set revoked=true");
  await assert.rejects(save(next.access_token));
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

test("a signed cookie also needs a live session, and logout revokes its copy", async t => {
  const { isolatedDatabase } = await import("./helpers/tbrain-database.mjs");
  const { client } = await isolatedDatabase(t);
  await createAccessTables(client);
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

test("native OAuth only accepts opted-in client callbacks and pins Codex's per-login path", async t => {
  const {validRequest,registration,consent,exchange}=await import("../lib/cloud-oauth.mjs");
  const {createHash}=await import("node:crypto");
  const original=process.env.TBRAIN_NATIVE_OAUTH;
  t.after(()=>{
    if (original===undefined) delete process.env.TBRAIN_NATIVE_OAUTH;
    else process.env.TBRAIN_NATIVE_OAUTH=original;
  });
  const origin=env.TBRAIN_ORIGIN, resource=origin+"/api/mcp";
  const verifier="v".repeat(43);
  const callback="http://127.0.0.1:57841/callback/tvQc0boVx6gl";
  const p=new URLSearchParams({client_id:"tbrain-codex",redirect_uri:callback,resource,
    response_type:"code",state:"nonce",scope:"read write offline_access",code_challenge_method:"S256",
    code_challenge:createHash("sha256").update(verifier).digest("base64url")});
  delete process.env.TBRAIN_NATIVE_OAUTH;
  assert.equal(validRequest(p,origin),false);
  process.env.TBRAIN_NATIVE_OAUTH="1";
  assert.ok(validRequest(p,origin));
  for (const [id,url] of [
    ["codex","http://127.0.0.1:57841/callback"],
    ["claude-code","http://localhost:57842/callback"],
    ["cursor","http://localhost:8787/callback"],
    ["droid","http://127.0.0.1:57843/callback"],
    ["gemini","http://localhost:57844/oauth/callback"],
    ["opencode","http://127.0.0.1:57845/callback"],
    ["claude-desktop","https://claude.ai/api/mcp/auth_callback"],
  ]) {
    const registered=await registration({redirect_uris:[url],client_name:"Untrusted"}).json();
    assert.equal(registered.client_id,"tbrain-"+id);
    assert.notEqual(registered.client_name,"Untrusted");
    const other=new URLSearchParams(p);
    other.set("client_id",registered.client_id);
    other.set("redirect_uri",url);
    assert.ok(validRequest(other,origin));
  }
  for (const url of [callback+"?x",callback+"#x",callback+"/..",callback+"%2f",callback+"\n",
    callback.replace("127.0.0.1","127.0.0.1.example"),callback.replace("57841","57842"),
    callback.replace("127.0.0.1","owner@127.0.0.1"),"https://claude.ai.example/api/mcp/auth_callback"]) {
    const bad=new URLSearchParams(p);
    bad.set("redirect_uri",url);
    assert.equal(validRequest(bad,origin),false);
    assert.equal(registration({redirect_uris:[url]}).status,400);
  }
  for (const field of ["state","code_challenge","resource","code_challenge_method"]) {
    const bad=new URLSearchParams(p);
    bad.delete(field);
    assert.equal(validRequest(bad,origin),false);
  }
  const {client,pool,headers}=await sessionSetup(t);
  const config={...env,TBRAIN_ALLOW_CAPTURE:"1",TBRAIN_WRITER_ORIGIN:"https://writer.example",
    TBRAIN_ALLOWED_SOURCE_IDS:"11111111-1111-4111-8111-111111111111"};
  const response=await consent(new Request(origin+"/oauth/authorize?"+p,{
    method:"POST",headers,body:new URLSearchParams({access:"write"})}),pool,config);
  assert.equal(response.status,303);
  const code=new URL(response.headers.get("location")).searchParams.get("code");
  const token=new URLSearchParams({client_id:"tbrain-codex",resource,grant_type:"authorization_code",
    code,code_verifier:verifier,redirect_uri:callback.replace("tvQc0boVx6gl","AAAAAAAAAAAA")});
  assert.equal((await exchange(client,token,origin)).status,400);
  token.set("redirect_uri",callback);
  const grant=await (await exchange(client,token,origin)).json();
  assert.equal(grant.scope,"read write offline_access");
  const rotate=new URLSearchParams({client_id:"tbrain-claude-code",resource,grant_type:"refresh_token",refresh_token:grant.refresh_token});
  assert.equal((await exchange(client,rotate,origin)).status,400);
  rotate.set("client_id","tbrain-codex");
  assert.equal((await (await exchange(client,rotate,origin)).json()).scope,grant.scope);
  assert.equal((await exchange(client,rotate,origin)).status,400);
});

test("agent opt-in preserves existing clients when a callback or ID is already registered", async () => {
  const {oauthClients}=await import("../lib/cloud-oauth.mjs");
  const configured=[
    {id:"tbrain-chatgpt",label:"ChatGPT",callback:"https://chatgpt.com/connector_platform_oauth_redirect"},
    {id:"tbrain-claude",label:"Claude",callback:"https://claude.ai/api/mcp/auth_callback"},
    {id:"tbrain-droid",label:"Other",callback:"https://client.example.test/callback"},
  ];
  const clients=oauthClients({TBRAIN_NATIVE_OAUTH:"1",TBRAIN_OAUTH_CLIENTS:JSON.stringify(configured)});
  assert.deepEqual(clients.slice(0,3),configured);
  assert.equal(clients.length,8);
  assert.ok(clients.some(c=>c.id==="tbrain-codex"));
  assert.equal(new Set(clients.map(c=>c.id)).size,clients.length);
  assert.equal(new Set(clients.map(c=>c.callback)).size,clients.length);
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

async function sessionSetup(t) {
  const {isolatedDatabase}=await import("./helpers/tbrain-database.mjs");
  const {client}=await isolatedDatabase(t);
  await createAccessTables(client);
  const pool={query:client.query.bind(client),connect:async()=>({query:client.query.bind(client),release(){}})};
  const {digest}=await import("../lib/cloud-mcp.mjs");
  const auth=cloudAuth(env);
  const cookie=auth.session(), other=auth.session();
  for(const session of [cookie,other]) await client.query("insert into tbrain_access.sessions values($1,'infinity')",[digest(session.split("=")[1])]);
  const headers={cookie,origin:env.TBRAIN_ORIGIN};
  return {client,pool,headers,cookie,other};
}

async function signedSetup(t) {
  const {proposals,review}=await import("../lib/approval.mjs");
  const {readFile}=await import("node:fs/promises");
  const {client,pool,headers,cookie,other}=await sessionSetup(t);
  await client.query("insert into tbrain_access.grants(label,digest) values('Test','key')");
  const send=(url,body,h=headers)=>review(new Request(url,{method:body?"POST":"GET",body,headers:h}),pool,{...env,BRAIN_SCHEMA:"brain_dev",TBRAIN_WRITER_ORIGIN:"https://writer.example"});
  const {generateKeyPairSync,createHash,sign,randomBytes}=await import("node:crypto");
  const {encodeCBOR}=await import("@levischuck/tiny-cbor");
  const {enrollment}=await import("../lib/passkey.mjs");
  const sql=await readFile("scripts/cloud-passkeys.sql","utf8");
  await client.query(sql.split("-- Only")[0]+"commit;");
  await client.query((await readFile("scripts/cloud-journal.sql","utf8")).split("-- Permissions")[0]);
  const {privateKey,publicKey}=generateKeyPairSync("ec",{namedCurve:"P-256"});
  const jwk=publicKey.export({format:"jwk"});
  const bytes=x=>new Uint8Array(Buffer.from(x,"base64url"));
  const b64=x=>Buffer.from(x).toString("base64url");
  const hash=x=>createHash("sha256").update(x).digest();
  const cose=encodeCBOR(new Map([[1,2],[3,-7],[-1,1],[-2,bytes(jwk.x)],[-3,bytes(jwk.y)]]));
  const id=b64(randomBytes(32));
  function credential(challenge,create=false,flags=5){
    const data=Buffer.from(JSON.stringify({challenge,type:create?"webauthn.create":"webauthn.get",origin:env.TBRAIN_ORIGIN}));
    const authData=Buffer.concat([hash(new URL(env.TBRAIN_ORIGIN).hostname),Buffer.from([flags|(create?64:0),0,0,0,0])]);
    const response={clientDataJSON:b64(data)};
    if(create){
      const registration=Buffer.concat([authData,Buffer.alloc(17),Buffer.from([32]),bytes(id),new Uint8Array(cose)]);
      response.attestationObject=b64(encodeCBOR(new Map([["fmt","none"],["attStmt",new Map()],["authData",new Uint8Array(registration)]])));
    }else{
      response.authenticatorData=b64(authData);
      response.signature=b64(sign("sha256",Buffer.concat([authData,hash(data)]),privateKey));
    }
    return JSON.stringify({challenge,response:{id,rawId:id,type:"public-key",response,clientExtensionResults:{}}});
  }
  const options=html=>JSON.parse(html.match(/const \{options,register,body,type\}=(.*);/)[1]);
  const enroll=body=>enrollment(new Request(env.TBRAIN_ORIGIN+"/passkey",{method:body?"POST":"GET",headers,body}),pool,env);
  const creation=options(await (await enroll()).text()).options;
  const registration=credential(creation.challenge,true);
  assert.match(await (await enroll(registration)).text(),/Pending verification/);
  assert.equal((await enroll(registration)).status,403);
  assert.equal((await client.query("select id from tbrain_access.passkeys where active")).rowCount,0);
  await client.query("update tbrain_access.passkeys set active=true");
  const {commitSigned}=await import("../lib/signed-memory.mjs");
  const pin=hash(Buffer.from(cose)).toString("hex");
  const proof=async url=>{
    const html=await (await send(url)).text();
    assert.ok(!html.includes("<script>"));
    const {options:opts,body}=options(html);
    return {body,challenge:opts.challenge};
  };
  const apply=(url,p,flags=5)=>send(url,p.body,{...headers,"x-tbrain-passkey":credential(p.challenge,false,flags)});
  return {pool,client,headers,credential,commitSigned,pin,cookie,other,proof,send,apply,proposals,review,id,cose,options,readFile};
}

test("owner review binds action, grant, session, content and expiry with idempotent writes",async t=>{
  const {pool,client,headers,commitSigned,pin,cookie,other,proof,send,apply,proposals,review,id,cose}=await signedSetup(t);
  t.mock.method(globalThis,"fetch",async (url,{body})=>{
    assert.equal(url,"https://writer.example/commit");
    const packet=JSON.parse(body);
    const commit=(data,k=pin)=>commitSigned(pool,"brain_dev",data,env.TBRAIN_ORIGIN,k);
    await assert.rejects(commit(packet,"wrong"));
    const changed=structuredClone(packet);
    changed.entry.input.raw="replaced";
    await assert.rejects(commit(changed));
    return Response.json(await commit(packet));
  });
  const agent=proposals(env,"key");
  const raw="remember <script>synthetic</script>";
  const url=agent.remember({raw}).review_url;
  assert.equal((await send(url,"approve=yes",{authorization:"Bearer key"})).status,401);
  assert.equal((await send(url+"a")).status,410);
  assert.equal((await review(new Request(url,{headers}),pool,env)).status,503,"no local writer fallback");
  const ok=await proof(url);
  assert.notEqual((await send(url,ok.body)).status,200,"a browser session alone must never save");
  assert.equal((await send(url,ok.body,{...headers,cookie:other})).status,403);
  assert.equal((await send(url,ok.body,{cookie,origin:"https://other.example"})).status,403);
  assert.equal((await send(agent.remember({raw:raw+"2"}).review_url,ok.body)).status,403);
  assert.equal((await client.query("select id from brain_dev.nodes")).rowCount,0);
  assert.equal((await apply(url,ok,1)).status,403);
  assert.equal((await apply(url,ok)).status,200);
  assert.equal((await apply(url,ok)).status,403);
  assert.equal((await apply(url,await proof(url))).status,200);
  const nodes=await client.query("select id,raw from brain_dev.nodes");
  assert.equal(nodes.rowCount,1);
  assert.equal(nodes.rows[0].raw,raw);
  const finish=agent.markComplete({raw:"mark this complete",nodeIds:[nodes.rows[0].id]}).review_url;
  const approve=await proof(finish);
  assert.equal((await send(finish,ok.body)).status,403);
  assert.equal((await client.query("select * from brain_dev.node_temporal_events")).rowCount,0);
  assert.equal((await apply(finish,{...approve,challenge:(await proof(url)).challenge})).status,403);
  assert.equal((await apply(finish,approve)).status,200);
  assert.equal((await apply(finish,approve)).status,403);
  assert.equal((await client.query("select * from brain_dev.node_temporal_events")).rowCount,1);
  const {verifyHistory}=await import("../lib/signed-memory.mjs");
  const rows=(await client.query("select * from tbrain_access.journal order by seq")).rows;
  assert.equal(rows.length,2,"one signed entry per applied operation");
  const key={id,public_key:Buffer.from(cose)};
  const checkpoint=await verifyHistory(rows,key,env.TBRAIN_ORIGIN);
  assert.equal(checkpoint,rows[1].head);
  await assert.rejects(verifyHistory(rows.slice(0,1),key,env.TBRAIN_ORIGIN,checkpoint));
  await assert.rejects(verifyHistory(rows.slice(1),key,env.TBRAIN_ORIGIN));
  rows[0].entry.input.raw="changed";
  await assert.rejects(verifyHistory(rows,key,env.TBRAIN_ORIGIN));
  await client.query("update tbrain_access.grants set revoked=true");
  assert.equal((await send(finish,approve.body)).status,403);
  t.mock.method(Date,"now",()=>new Date().getTime()+16*60000);
  assert.equal((await send(url,ok.body)).status,410);
});

test("hosted OAuth and agent discovery give truthful instructions when imports are paused", async () => {
  const {remoteMcp} = await import("../lib/cloud-mcp.mjs");
  for (const client_id of ["chatgpt", null]) {
    const pool = {query:async()=>({rows:[{client_id}]})};
    const req = listTools("b".repeat(43));
    const run = async(method,params) => (await (await remoteMcp(new Request(req.url,{
      method:"POST",headers:req.headers,body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})
    }),pool,env)).json()).result;
    const init = await run("initialize",{protocolVersion:"2025-03-26",capabilities:{},clientInfo:{name:"test",version:"1"}});
    assert.doesNotMatch(init.instructions,/archive_day/);
    const format = (await run("tools/call",{name:"transfer_format",arguments:{}})).structuredContent;
    assert.equal(format.capture_enabled,false);
    assert.equal(format.owner_import,"paused");
    assert.doesNotMatch(JSON.stringify(format.workflow),/archive_day/);
    assert.equal(format.import_command,undefined);
  }
});

test("hosted archive survives a lost reply and a new client verifies the original evidence",async t=>{
  const {pool,client,headers,credential,commitSigned,pin,review,id,cose,options,readFile}=await signedSetup(t);
  const {remoteMcp,digest}=await import("../lib/cloud-mcp.mjs");
  const {importPacket}=await import("../lib/cloud-import.mjs");
  const {verifyHistory}=await import("../lib/signed-memory.mjs");
  const {tbrainRuntimeConfig}=await import("../scripts/tbrain-mcp.mjs");
  const {fixture}=await import("./helpers/tbrain-fixture.mjs");
  const {source_id,source_key,revision,messages,reflection}=fixture();
  const oldSchema=process.env.BRAIN_SCHEMA;
  process.env.BRAIN_SCHEMA="brain_dev";
  t.after(()=>{if(oldSchema===undefined) delete process.env.BRAIN_SCHEMA; else process.env.BRAIN_SCHEMA=oldSchema;});
  const config={...env,TBRAIN_WRITER_ORIGIN:"https://writer.example",BRAIN_SCHEMA:"brain_dev",
    TBRAIN_ALLOW_CAPTURE:"1",TBRAIN_ALLOWED_SOURCE_IDS:source_id};
  const key="o".repeat(43), second="b".repeat(43);
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'synthetic','test')",[source_id]);
  await client.query("insert into tbrain_access.grants(label,digest,revoked,expires,client_id) values('OAuth',$1,false,'infinity','chatgpt'),('Agent',$2,false,'infinity',null)",[digest(key),digest(second)]);
  const call=async(token,name,args={})=>{
    const req=listTools(token);
    const res=await remoteMcp(new Request(req.url,{method:"POST",headers:req.headers,
      body:JSON.stringify({jsonrpc:"2.0",id:2,method:"tools/call",params:{name,arguments:args}})}),pool,config);
    const {result}=await res.json();
    assert.ok(result && !result.isError,JSON.stringify(result));
    return result.structuredContent;
  };
  const format=await call(key,"transfer_format");
  assert.equal(format.capture_enabled,false);
  assert.equal(format.owner_import,"passkey_required");
  const input={source_id,source_key,revision,messages,reflection,platform:"chatgpt"};
  const draft=await call(key,"prepare_capture",input);
  assert.equal(draft.saved,false);
  const url=draft.review.review_url;
  assert.ok(url && !url.includes("pottery"));
  const page=async()=> {
    const html=await (await review(new Request(url,{headers}),pool,config)).text();
    assert.match(html,/Maybe I could learn pottery/);
    assert.match(html,/provisional/);
    return options(html);
  };
  const sign=async({body,options:{challenge}},flags=5)=>review(new Request(url,{method:"POST",body,
    headers:{...headers,"x-tbrain-passkey":credential(challenge,false,flags)}}),pool,config);
  assert.equal((await sign(await page(),1)).status,403);
  assert.equal((await client.query("select id from brain_dev.archive_records")).rowCount,0);

  // Exercise the real grants on an isolated cluster when the test user can create roles.
  const role="test_writer_"+id.toLowerCase().replace(/[^a-z]/g,"");
  const restricted=(await client.query("select rolsuper from pg_roles where rolname=current_user")).rows[0].rolsuper;
  if (restricted) {
    await client.query("create role "+role+" nologin");
    t.after(async()=>{
      const {makeClient}=await import("../scripts/brain.mjs");
      const admin=makeClient({connectionString:process.env.DATABASE_URL_DEV});
      await admin.connect();
      try { await admin.query("drop role "+role); } finally { await admin.end(); }
    });
    await client.query("grant usage on schema tbrain_access,brain_dev to "+role+
      "; grant select on tbrain_access.passkeys,tbrain_access.grants to "+role+
      "; grant select,insert on tbrain_access.journal to "+role);
    const sql=await readFile("scripts/cloud-archive-writer.sql","utf8");
    await client.query(sql.replaceAll("public.","brain_dev.").replaceAll("tbrain_signed_writer",role));
  }
  let loseReply=true;
  const errors=[];
  const delegated="w."+"z".repeat(43);
  await client.query("insert into tbrain_access.grants(label,digest,capture,client_id) values('App',$1,true,'app')",[digest(delegated)]);
  t.mock.method(globalThis,"fetch",async (endpoint,{body,headers,redirect})=>{
    assert.equal(endpoint,"https://writer.example/commit");
    const packet=JSON.parse(body);
    const commit=(data,cfg=tbrainRuntimeConfig(config))=>commitSigned(pool,"brain_dev",data,env.TBRAIN_ORIGIN,pin,cfg);
    if(restricted) await client.query("set role "+role);
    try {
      if(headers?.Authorization) {
        assert.equal(redirect,"error");
        assert.equal(headers.Authorization,"Bearer "+delegated);
        const {commitAgent}=await import("../lib/agent-write.mjs");
        return Response.json(await commitAgent(pool,"brain_dev",delegated,packet,tbrainRuntimeConfig(config)));
      }
      const changed=structuredClone(packet);
      changed.transfer.messages[0].text="different";
      await assert.rejects(commit(changed));
      await assert.rejects(commit(packet,{allowCapture:false}));
      const result=await commit(packet);
      if(loseReply) {loseReply=false; return new Response(null,{status:503});}
      return Response.json(result);
    } catch(error) {
      if (error.code==="conflict") return Response.json({error:error.code},{status:409});
      if (error.code==="excluded") return Response.json({error:error.code},{status:403});
      errors.push(error.message);
      throw error;
    } finally {if(restricted) await client.query("reset role");}
  });
  const first=await page();
  assert.equal((await review(new Request(url,{headers:{...headers,"x-tbrain-passkey":credential(first.options.challenge)}}),pool,config)).status,403);
  assert.equal((await sign(first)).status,503);
  assert.deepEqual(errors,[]);
  assert.equal((await sign(first)).status,403);
  const receipt=(await client.query("select receipt from brain_dev.archive_records")).rows[0].receipt;
  const retry=await sign(await page());
  assert.equal(retry.status,200);
  assert.match(await retry.text(),new RegExp("Already archived.*"+receipt.id));
  const found=await call(second,"read_receipt",{id:receipt.id});
  assert.equal(found.reflection_status,"provisional");
  assert.equal((await call(second,"read_evidence",{id:found.evidence_ids[0]})).evidence.text,messages[0].text);
  const large=await call(second,"prepare_capture",{...input,source_key:"another",messages:[{role:"user",text:"a".repeat(7000)}]});
  assert.equal(large.review.state,"file_required");
  const upload=async packet=>{
    const post=proof=>importPacket(pool,packet,config,new Request(env.TBRAIN_ORIGIN+"/api/ingest",{
      method:"POST",headers:{...headers,...(proof && {"x-tbrain-passkey":proof})}}));
    const gate=await post();
    assert.equal(gate.status,428);
    return post(credential((await gate.json()).options.challenge));
  };
  assert.equal((await upload(large.transfer)).status,200);
  assert.deepEqual(errors,[]);
  assert.equal((await upload({...large.transfer,source_key})).status,409);
  const direct=await call(delegated,"prepare_capture",{...input,source_key:"direct"});
  assert.equal(direct.review,undefined);
  const saved=await call(delegated,"archive_day",{transfer:direct.transfer});
  assert.equal(saved.replayed,false);
  assert.equal((await call(delegated,"archive_day",{transfer:direct.transfer})).replayed,true);
  const verified=await call(second,"read_receipt",{id:saved.id});
  assert.equal((await call(second,"read_evidence",{id:verified.evidence_ids[0]})).evidence.text,messages[0].text);
  await client.query("update brain_dev.sources set exclusions=$1 where id=$2",[JSON.stringify([{value:"pottery"}]),source_id]);
  assert.equal((await upload({...draft.transfer,source_key:"blocked"})).status,403);
  const rows=(await client.query("select * from tbrain_access.journal order by seq")).rows;
  assert.equal(rows.length,2);
  assert.ok(!JSON.stringify(rows).includes("pottery"));
  assert.equal(await verifyHistory(rows,{id,public_key:Buffer.from(cose)},env.TBRAIN_ORIGIN),rows[1].head);
  assert.equal((await client.query("select id from brain_dev.nodes")).rowCount,0);
  await client.query("update tbrain_access.grants set revoked=true");
  assert.equal((await review(new Request(url,{headers}),pool,config)).status,403);
});

test("an offline Markdown recovery preserves original bytes, quoted text and provisional authorship", async () => {
  const {fileTransfer,selectPassage}=await import("../lib/archive-file.mjs");
  const {prepareTransfer}=await import("../scripts/lib/tbrain-transfer.mjs");
  const raw="\uFEFFHeading\r\nKeep  spaces\r\nand typpos.\r\nReflection\nA possibility.\n";
  const displayed=raw.replaceAll("\r\n","\n");
  const entry=selectPassage(raw,displayed.indexOf("Keep"),displayed.indexOf("Reflection")-1);
  const reflection=selectPassage(raw,displayed.indexOf("A possibility"),displayed.length);
  assert.equal(entry,"Keep  spaces\r\nand typpos.");
  const build=text=>fileTransfer(raw,"11111111-1111-4111-8111-111111111111","backup","chatgpt",text,reflection);
  const {bundle}=prepareTransfer(build(entry));
  assert.equal(bundle.original.text,raw);
  assert.equal(bundle.messages[0].role,"unknown");
  assert.equal(bundle.messages[0].text,entry);
  assert.equal(bundle.reflection.text,"A possibility.\n");
  assert.equal(bundle.reflection.status,"provisional");
  assert.throws(()=>build("invented"));
});

test("retiring a key cannot revoke another agent, an OAuth grant, or a refresh token", async t => {
  const {client}=await sessionSetup(t);
  const {randomToken,digest}=await import("../lib/cloud-mcp.mjs");
  const {retireKey}=await import("../lib/cloud-oauth.mjs");
  const key="w."+randomToken(), other=randomToken(), access="w."+randomToken(), refresh="w."+randomToken();
  await client.query(`insert into tbrain_access.grants(label,digest,client_id,refresh_digest)
    values ('old',$1,null,null),('other',$2,null,null),('OAuth',$3,'app',$4)`,
    [key,other,access,refresh].map(digest));
  const retire=(value)=>retireKey(new Request(env.TBRAIN_ORIGIN+"/oauth/retire-key",{
    method:"POST",headers:{Authorization:"Bearer "+value}}),client);
  assert.equal((await retire("")).status,400);
  for(const value of [access,refresh,key.slice(2),key,key]) assert.equal((await retire(value)).status,204);
  const {rows}=await client.query("select label from tbrain_access.grants where revoked");
  assert.deepEqual(rows,[{label:"old"}]);
});
