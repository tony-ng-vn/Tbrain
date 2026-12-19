import { sessionDigest } from "./cloud-auth.mjs";
import { requirePasskey } from "./passkey.mjs";
import { archiveEntry, memoryChallenge } from "./signed-memory.mjs";
import { readReceipt } from "../scripts/lib/tbrain-store.mjs";
import { sourceIsAllowed } from "../scripts/lib/tbrain-transfer.mjs";
import { tbrainRuntimeConfig } from "../scripts/lib/tbrain-config.mjs";
import { ownerImportConfigured } from "./owner-import-config.mjs";

const headers = {"Cache-Control":"private, no-store"};
const fail = (error,status) => Response.json({error},{status,headers});

// File imports and private review links use the same passkey and independent writer.
// Verify a committed receipt through the reader before reporting persistence.
export async function importPacket(pool,input,env=process.env,request,grant=null,expires=Date.now()+300000) {
  const config = tbrainRuntimeConfig(env);
  if (!config.allowCapture || !sourceIsAllowed(input?.source_id,config.allowedSourceIds))
    return fail("Source is not approved for capture.",403);
  let entry;
  try { entry=archiveEntry(input,request && sessionDigest(request),grant); }
  catch { return fail("Invalid Tbrain transfer.",400); }
  if (!ownerImportConfigured(env)) return fail("Archive imports are paused. Keep your original transfer.",503);
  const submitting=request.headers.has("x-tbrain-passkey");
  if (submitting && request.method!=="POST") return fail("Approval requires a POST.",403);
  const challenge=submitting ? undefined : await memoryChallenge(pool,entry,expires);
  const gate=await requirePasskey(request,pool,["import",entry],env,challenge);
  if (gate) return gate;
  try {
    const assertion=JSON.parse(request.headers.get("x-tbrain-passkey"));
    const response=await fetch(env.TBRAIN_WRITER_ORIGIN+"/commit",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
      headers:{"Content-Type":"application/json"},body:JSON.stringify({entry,assertion,transfer:input})
    });
    const result=await response.json();
    if (response.status===409 && result.error==="conflict") return fail("Conflicting archive revision. Check the original receipt.",409);
    if (response.status===403 && result.error==="excluded") return fail("Excluded by source permissions.",403);
    if (!response.ok || !/^[a-f0-9]{64}$/.test(result.head)) throw Error();
    const receipt=await readReceipt(pool,env.BRAIN_SCHEMA || "public",result.receipt_id);
    if (receipt.state!=="committed" || receipt.id!==result.receipt_id ||
        (receipt.digest!==entry.input.digest && receipt.stored_digest!==entry.input.digest) ||
        receipt.stored_digest!==entry.input.stored_digest) throw Error();
    return Response.json({receipt_id:receipt.id,head:result.head,replayed:result.replayed,
      output:(result.replayed?"Already archived":"Archived")+" as unratified evidence. Verified receipt "+
        receipt.id+". History checkpoint "+result.head},{headers});
  } catch {
    return fail("Archive unconfirmed. Retry the identical transfer to recover its receipt. Keep the same source key and revision.",503);
  }
}
