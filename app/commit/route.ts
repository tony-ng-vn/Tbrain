import { commitAgent } from "@/lib/agent-write.mjs";
import { tbrainRuntimeConfig } from "@/scripts/lib/tbrain-config.mjs";
import { pool } from "@/lib/db";
import { commitSigned } from "@/lib/signed-memory.mjs";

// Only the independent writer has this pin and a database role with INSERT.
// Signed reviews and owner-delegated agents use separate authorization checks.
export async function POST(request: Request) {
  const { TBRAIN_OWNER_KEY_SHA256: pin, TBRAIN_ORIGIN: origin } = process.env;
  if (!pin || !origin || !/^[0-9a-f]{64}$/.test(pin) || process.env.TBRAIN_WRITER_ORIGIN)
    return new Response(null,{status:404});
  try {
    const authorization=request.headers.get("authorization");
    const key=authorization?.match(/^Bearer (w\.[-\w]{43})$/)?.[1];
    if (authorization && !key) return new Response(null,{status:403});
    const body=await request.json();
    const receipt=key ? await commitAgent(pool,"public",key,body,tbrainRuntimeConfig())
      : await commitSigned(pool,"public",body,origin,pin,tbrainRuntimeConfig());
    return Response.json(receipt,{headers:{"Cache-Control":"no-store"}});
  } catch (err) {
    const code = (err as {code?:string})?.code;
    if (code === "conflict" || code === "excluded")
      return Response.json({error:code},{status:code==="conflict"?409:403,headers:{"Cache-Control":"no-store"}});
    return new Response(null,{status:403});
  }
}
