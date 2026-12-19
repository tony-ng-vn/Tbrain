import { createHash } from "node:crypto";
import { z } from "zod";
import { importArchive } from "../scripts/brain.mjs";
import { addMemoryNode, completeMemoryNodes } from "../scripts/lib/memory-writes.mjs";
import { explicitTypeFromRaw, titleFromRaw, isExplicitRememberCommand, isExplicitCompletionCommand } from "../scripts/fuzzy-brain-mcp.mjs";

export function agentWrites(origin,key) {
  async function send(action,input) {
    const response=await fetch(origin+"/commit",{method:"POST",redirect:"error",cache:"no-store",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},
      body:JSON.stringify({action,input})});
    if (!response.ok) {
      const code=(await response.json().catch(()=>null))?.error;
      throw Object.assign(Error("Write failed"),{code:code==="conflict"||code==="excluded"?code:"unavailable"});
    }
    return response.json();
  }
  return {remember:input=>send("remember",input),markComplete:input=>send("mark_complete",input),
    archiveDay:transfer=>send("archive",transfer)};
}

// Never trust an operation, grant ID, title or readable supplied by the reader.
// Check the entire credential independently, including before replaying a receipt.
export async function commitAgent(pool,schema,key,{action,input},config) {
  if (!/^w\.[-\w]{43}$/.test(key) || !config.allowCapture) throw Error("Denied");
  const hash=createHash("sha256").update(key).digest("hex");
  const client=await pool.connect();
  try {
    const check=async()=>{
      if ((await client.query("select 1 from tbrain_access.grants where digest=$1 and not revoked and expires>now()",[hash])).rowCount!==1)
        throw Error("Expired access");
    };
    await check();
    if (action==="archive") return await importArchive(client,schema,input,{...config,signedImport:{check,record:check}});
    const request_id=z.uuid().optional().parse(input.requestId);
    const raw=z.string().min(1).parse(input.raw);
    if (action==="remember" && isExplicitRememberCommand(raw)) {
      const type=explicitTypeFromRaw(z.string().trim().min(1).max(80).optional().parse(input.type),raw);
      return await addMemoryNode(client,schema,{request_id,type,raw,title:titleFromRaw(raw)},{record:check});
    }
    if (action==="mark_complete" && isExplicitCompletionCommand(raw)) {
      const node_ids=z.array(z.uuid()).min(1).max(20).parse(input.nodeIds);
      return await completeMemoryNodes(client,schema,{request_id,raw,node_ids},{record:check});
    }
    throw Error("Invalid operation");
  } finally {client.release();}
}
