import { pool } from "@/lib/db";
import { commitSigned } from "@/lib/signed-memory.mjs";

// Only the independent writer has this pin and a database role with INSERT.
// No sessions, bearer tokens or caller-provided public keys authorize writes.
export async function POST(request: Request) {
  const { TBRAIN_OWNER_KEY_SHA256: pin, TBRAIN_ORIGIN: origin } = process.env;
  if (!pin || !origin || !/^[0-9a-f]{64}$/.test(pin) || process.env.TBRAIN_WRITER_ORIGIN)
    return new Response(null,{status:404});
  try {
    const receipt=await commitSigned(pool,"public",await request.json(),origin,pin);
    return Response.json(receipt,{headers:{"Cache-Control":"no-store"}});
  } catch {
    return new Response(null,{status:403});
  }
}
