import {cloudAuth,sessionDigest} from "../lib/cloud-auth.mjs";
import {makeClient} from "../scripts/brain.mjs";
// Run the compiled application against a new, isolated database. No provider
// credentials, real accounts or production records are required.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { connectionEnvironment } from "../scripts/tbrain-backup.mjs";
import { env } from "./helpers/cloud.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";

const url=process.env.DATABASE_URL;
assert.ok(["127.0.0.1","localhost","::1"].includes(connectionEnvironment(url).PGHOST));
assert.match(new URL(url).pathname,/^\/tbrain_test_[0-9a-f]{32}$/);
const {source_id,source_key,revision,messages}=fixture();
Object.assign(process.env,env,{NODE_ENV:"production",BRAIN_SCHEMA:"brain_dev",
  TBRAIN_WRITER_ORIGIN:"https://writer.invalid",TBRAIN_OWNER_KEY_SHA256:"",
  TBRAIN_ALLOWED_SOURCE_IDS:source_id,TBRAIN_ALLOW_CAPTURE:"1",TBRAIN_SECRET:randomBytes(32).toString("hex")});
async function probe(){
  const callback="https://chatgpt.com/connector_platform_oauth_redirect";
  process.env.TBRAIN_OAUTH_CLIENTS=JSON.stringify([{id:"tbrain-chatgpt",label:"ChatGPT",callback}]);
  const cookie=cloudAuth().session();
  const client=makeClient({connectionString:url});
  await client.connect();
  try {
    await client.query("insert into tbrain_access.sessions values($1,'infinity')",[sessionDigest(new Request(env.TBRAIN_ORIGIN,{headers:{cookie}}))]);
  } finally {await client.end();}
  const {default:next}=await import("next");
  const app=next({dev:false,hostname:"127.0.0.1"});
  const server=createServer(app.getRequestHandler());
  await app.prepare();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port;
  const verifier=randomBytes(32).toString("base64url");
  const resource=env.TBRAIN_ORIGIN+"/api/mcp";
  const authorize=base+"/oauth/authorize?"+new URLSearchParams({client_id:"tbrain-chatgpt",redirect_uri:callback,
    resource,response_type:"code",state:"smoke",scope:"read offline_access",
    code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")});
  const page=await fetch(authorize,{headers:{cookie},redirect:"manual"});
  assert.equal(page.status,200);
  const html=await page.text();
  assert.match(html,/Allow read and save/);
  assert.match(html,/<meta name="referrer" content="same-origin">/);
  // A no-referrer policy gives the browser form POST a null Origin.
  assert.equal(page.headers.get("referrer-policy"),"same-origin");
  const submit=(origin,access)=>fetch(authorize,{headers:{cookie,origin},method:"POST",redirect:"manual",body:new URLSearchParams({access})});
  assert.equal((await submit("null","write")).status,403);
  async function connect(access) {
    const accepted=await submit(env.TBRAIN_ORIGIN,access);
    assert.equal(accepted.status,303);
    const redirect=new URL(accepted.headers.get("location"));
    assert.equal(redirect.origin+redirect.pathname,callback);
    assert.equal(redirect.searchParams.get("state"),"smoke");
    const response=await fetch(base+"/oauth/token",{method:"POST",redirect:"manual",body:new URLSearchParams({
      grant_type:"authorization_code",client_id:"tbrain-chatgpt",resource,redirect_uri:callback,
      code:redirect.searchParams.get("code"),code_verifier:verifier})});
    assert.equal(response.status,200);
    const {scope,access_token}=await response.json();
    assert.equal(scope,access==="write"?"read write offline_access":"read offline_access");
    return access_token;
  }
  const archive=await fetch(base+"/archive",{redirect:"manual"});
  assert.equal(archive.status,307);
  assert.match(archive.headers.get("content-security-policy"),/frame-ancestors 'none'/);
  assert.equal((await fetch(base+"/api/ingest",{method:"POST"})).status,401);
  assert.equal((await fetch(base+"/api/mcp")).status,401);
  const invoke=async(token,method,params)=>{
    const response=await fetch(base+"/api/mcp",{method:"POST",
      headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
    assert.equal(response.status,200);
    const {result}=await response.json();
    assert.ok(result && !result.isError);
    return result.structuredContent ?? result;
  };
  for (const access of ["read","write"]) {
    const token=await connect(access);
    const save=access==="write";
    // Retirement of a static key must never disconnect an OAuth client.
    assert.equal((await fetch(base+"/oauth/retire-key",{method:"POST",headers:{Authorization:"Bearer "+token}})).status,204);
    const names=(await invoke(token,"tools/list",{})).tools.map(tool=>tool.name);
    for (const name of ["prepare_capture","recall","search_archive","explore_archive"]) assert.ok(names.includes(name),name);
    for (const name of ["archive_day","remember","mark_complete"]) assert.equal(names.includes(name),save,name);
    const call=(name,args={})=>invoke(token,"tools/call",{name,arguments:args});
    const status=await call("status");
    assert.equal(status.storage,"ready");
    assert.equal(status.capture_enabled,save);
    const format=await call("transfer_format");
    assert.equal(format.capture_enabled,save);
    assert.equal(format.owner_import,save?undefined:"passkey_required");
    const draft=await call("prepare_capture",{source_id,source_key,revision,platform:"chatgpt",messages});
    assert.equal(draft.saved,false);
    assert.equal(draft.review?.state,save?undefined:"approval_required");
  }
  server.closeAllConnections();
  server.close();
  await app.close();
}

// Next registers its own exception handlers and owns a separate database pool.
// Always set an explicit result and let the parent check storage after exit.
try {
  await probe();
  console.log("Compiled hosted routes passed.");
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
