// Run the compiled application against a new, isolated database. No provider
// credentials, real accounts or production records are required.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { connectionEnvironment } from "../scripts/tbrain-backup.mjs";
import { env } from "./helpers/cloud.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";

const token=process.env.TBRAIN_SMOKE_TOKEN;
const url=process.env.DATABASE_URL;
assert.ok(token && ["127.0.0.1","localhost","::1"].includes(connectionEnvironment(url).PGHOST));
assert.match(new URL(url).pathname,/^\/tbrain_test_[0-9a-f]{32}$/);
const {source_id,source_key,revision,messages}=fixture();
Object.assign(process.env,env,{NODE_ENV:"production",BRAIN_SCHEMA:"brain_dev",
  TBRAIN_WRITER_ORIGIN:"https://writer.invalid",TBRAIN_OWNER_KEY_SHA256:"",
  TBRAIN_ALLOWED_SOURCE_IDS:source_id,TBRAIN_ALLOW_CAPTURE:"1",TBRAIN_SECRET:randomBytes(32).toString("hex")});
async function probe(){
  const {default:next}=await import("next");
  const app=next({dev:false,hostname:"127.0.0.1"});
  const server=createServer(app.getRequestHandler());
  await app.prepare();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port;
  const archive=await fetch(base+"/archive",{redirect:"manual"});
  assert.equal(archive.status,307);
  assert.match(archive.headers.get("content-security-policy"),/frame-ancestors 'none'/);
  assert.equal((await fetch(base+"/api/ingest",{method:"POST"})).status,401);
  assert.equal((await fetch(base+"/api/mcp")).status,401);
  const invoke=async(method,params)=>{
    const response=await fetch(base+"/api/mcp",{method:"POST",
      headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
    assert.equal(response.status,200);
    const {result}=await response.json();
    assert.ok(result && !result.isError);
    return result.structuredContent ?? result;
  };
  const names=(await invoke("tools/list",{})).tools.map(tool=>tool.name);
  assert.ok(names.includes("prepare_capture") && !names.includes("archive_day") && !names.includes("remember"));
  const call=(name,args={})=>invoke("tools/call",{name,arguments:args});
  assert.equal((await call("status")).storage,"ready");
  assert.equal((await call("transfer_format")).owner_import,"passkey_required");
  const draft=await call("prepare_capture",{source_id,source_key,revision,platform:"chatgpt",messages});
  assert.equal(draft.saved,false);
  assert.equal(draft.review.state,"approval_required");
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
