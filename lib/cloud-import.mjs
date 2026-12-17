import { importArchive } from "../scripts/brain.mjs";
import { sourceIsAllowed, validateTransfer } from "../scripts/lib/tbrain-transfer.mjs";
import { tbrainRuntimeConfig } from "../scripts/tbrain-mcp.mjs";

export async function importPacket(pool, input, env = process.env) {
  const config = tbrainRuntimeConfig(env);
  if (!config.allowCapture || !sourceIsAllowed(input?.source_id, config.allowedSourceIds))
    return Response.json({error:"Source is not approved for capture."},{status:403});
  try { validateTransfer(input); }
  catch { return Response.json({error:"Invalid Tbrain transfer."},{status:400}); }
  const client = await pool.connect();
  try {
    const receipt = await importArchive(client, "public", input, config);
    client.release();
    return Response.json({output:(receipt.replayed ? "Already archived" : "Archived") +
      " as unratified evidence. Receipt " + receipt.id}, {headers:{"Cache-Control":"no-store"}});
  } catch(error) {
    client.release(true);
    const messages = { conflict:"Conflicting archive revision.", excluded:"Excluded by source permissions." };
    return Response.json({error:messages[error.code] || "Archive import unavailable."},
      {status:error.code === "conflict" ? 409 : error.code === "excluded" ? 403 : 503});
  }
}
