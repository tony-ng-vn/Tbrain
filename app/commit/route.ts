import { tbrainRuntimeConfig } from "@/scripts/lib/tbrain-config.mjs";
import { pool } from "@/lib/db";
import { commitSigned } from "@/lib/signed-memory.mjs";

// Only the independent writer has this pin and a database role with INSERT.
// No sessions, bearer tokens or caller-provided public keys authorize writes.
export async function POST(request: Request) {
  const { TBRAIN_OWNER_KEY_SHA256: pin, TBRAIN_ORIGIN: origin } = process.env;
  if (!pin || !origin || !/^[0-9a-f]{64}$/.test(pin) || process.env.TBRAIN_WRITER_ORIGIN)
    return new Response(null,{status:404});
  try {
    const receipt=await commitSigned(pool,"public",await request.json(),origin,pin,tbrainRuntimeConfig());
    return Response.json(receipt,{headers:{"Cache-Control":"no-store"}});
  } catch (err) {
    const code = (err as {code?:string})?.code;
    if (code === "conflict" || code === "excluded")
      return Response.json({error:code},{status:code==="conflict"?409:403,headers:{"Cache-Control":"no-store"}});
    return new Response(null,{status:403});
  }
}
