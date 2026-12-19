import { importPacket } from "./cloud-import.mjs";
import { requirePasskey, interactivePage } from "./passkey.mjs";
import { createHash, createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { cloudAuth } from "./cloud-auth.mjs";
import { explicitTypeFromRaw, titleFromRaw } from "../scripts/fuzzy-brain-mcp.mjs";
import { memoryChallenge } from "./signed-memory.mjs";
import { schemaTables } from "../scripts/brain.mjs";
import { inferDeadline } from "../scripts/lib/temporal.mjs";

// An encrypted ticket carries the proposal, never permission to execute it.
// No pending text is stored in Postgres or placed in plaintext in URLs.
function key(env) {
  if (!(env.TBRAIN_SECRET?.length >= 32 && env.TBRAIN_ORIGIN && env.TBRAIN_OWNER)) throw Error("Missing owner configuration");
  return createHmac("sha256", env.TBRAIN_SECRET)
    .update(JSON.stringify(["proposal-v1",env.TBRAIN_ORIGIN,env.TBRAIN_OWNER])).digest();
}

export function proposals(env, grant) {
  function issue(action, input) {
    const expires = Date.now() + 15 * 60_000;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm",key(env),iv);
    const data = cipher.update(JSON.stringify({grant,action,input,expires}));
    const ticket = Buffer.concat([iv,data,cipher.final(),cipher.getAuthTag()]).toString("base64url");
    if (ticket.length > 7000) throw Object.assign(Error("Proposal too large"),{code:"invalid"});
    return {state:"approval_required",request_id:input.request_id,expires_at:new Date(expires).toISOString(),
      review_url:env.TBRAIN_ORIGIN+"/approve?ticket="+ticket,
      message:"Nothing saved. Give the owner this private link. Never open or approve it for them. Verify the receipt after approval."};
  }
  return {
    approvalRequired:true,
    archive(transfer) {
      try { return issue("archive",transfer); }
      catch (error) {
        if (error.code!=="invalid") throw error;
        return {state:"file_required",message:"Give the owner the transfer as a JSON file for import. Nothing saved."};
      }
    },
    remember({raw,type,requestId}) {
      const title = titleFromRaw(raw);
      const deadline = inferDeadline({title,text:raw});
      return issue("remember",{request_id:requestId ?? randomUUID(),type:explicitTypeFromRaw(type,raw),
        title,raw,deadline_at:deadline?.dueAt ?? null});
    },
    markComplete({nodeIds,raw,requestId}) {
      return issue("mark_complete",{request_id:requestId ?? randomUUID(),node_ids:[...new Set(nodeIds)].sort(),raw});
    },
  };
}

function readTicket(ticket,env) {
  if (!/^[-\w]{40,7000}$/.test(ticket)) return;
  const buf = Buffer.from(ticket,"base64url");
  if (buf.toString("base64url") !== ticket) return;
  const decipher = createDecipheriv("aes-256-gcm",key(env),buf.subarray(0,12));
  decipher.setAuthTag(buf.subarray(-16));
  try {
    const data = JSON.parse(Buffer.concat([decipher.update(buf.subarray(12,-16)),decipher.final()]).toString());
    if (data.expires > Date.now()) return data;
  } catch { /* malformed or modified */ }
}

const escape = s => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
function page(body,status=200) {
  return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Tbrain approval</title>'+
    '<main style="margin:3rem auto;max-width:42rem;font:18px/1.5 system-ui;overflow-wrap:anywhere">'+body+'</main>', {
    status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"private, no-store","Referrer-Policy":"no-referrer",
      "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"}});
}

export async function review(request,pool,env=process.env) {
  const auth = cloudAuth(env);
  const preview = request.method === "GET";
  if (!auth.hosted || (!preview && request.method !== "POST")) return page("Unavailable",404);
  const denied = await auth.authorize(request,pool);
  if (denied) return preview && denied.status===401
    ? page('<a href="/api/auth/login" target="_blank" rel="noreferrer">Sign in to Tbrain</a>, then reload this tab to review.',401)
    : denied;
  const ticket = new URL(request.url).searchParams.get("ticket") ?? "";
  const proposal = readTicket(ticket,env);
  if (!proposal) return page("Invalid or expired proposal. Nothing saved.",410);
  const {grant,input,action,expires} = proposal;
  const archive=action==="archive";
  const result = await pool.query(`select label from tbrain_access.grants where digest=$1 and not revoked and expires>now() ${archive?"":"and client_id is null"}`,[grant]);
  if (!result.rowCount) return page("Agent access revoked.",403);
  const schema = env.BRAIN_SCHEMA || "public";
  const save = action==="remember";
  const details = {agent:result.rows[0].label,action,...input};
  if (!save && !archive) {
    const targets = await pool.query(`select id,title,raw from ${schemaTables(schema).nodes} where id=any($1::uuid[]) order by id`,[input.node_ids]);
    if (targets.rowCount!==input.node_ids.length) return page("Target unavailable.",409);
    details.targets = targets.rows;
  }
  const view = JSON.stringify(details,null,2);
  const proof = createHmac("sha256",env.TBRAIN_SECRET)
    .update(JSON.stringify(["approve-v1",request.headers.get("cookie"),ticket,view])).digest("hex");
  const body = preview ? "approve="+proof : await request.text();
  const submitted = new URLSearchParams(body).get("approve") ?? "";
  if (!/^[a-f0-9]{64}$/.test(submitted) || !timingSafeEqual(Buffer.from(submitted),Buffer.from(proof)) || expires<=Date.now() || body!=="approve="+proof)
    return page("Approval missing or changed. Review again.",403);
  if (archive) {
    const response=await importPacket(pool,input,env,request,grant,expires);
    const data=await response.json();
    if (preview && response.status===428 && data.options) {
      return interactivePage('<h1>Archive this conversation?</h1>'+
        '<p>Unratified evidence only. The assistant reflection stays provisional. Review the entire transfer before signing.</p>'+
        '<pre style="white-space:pre-wrap;unicode-bidi:plaintext">'+escape(view)+'</pre>',
        "Approve archive",data.options,false,body);
    }
    return page(escape(data.output ?? data.error ?? "Reload and review again."),response.status);
  }
  const writer=env.TBRAIN_WRITER_ORIGIN;
  if (!/^https:\/\/[a-z0-9.-]+$/.test(writer ?? "") || writer===env.TBRAIN_ORIGIN)
    return page("Memory changes are paused. Nothing saved.",503);
  const entry={grant,action,input,reviewHash:createHash("sha256").update(view).digest("hex")};
  const challenge=preview ? await memoryChallenge(pool,entry,expires) : undefined;
  const gate=await requirePasskey(request,pool,["memory",proof],env,challenge);
  if (preview) {
    if (gate?.status!==428) return page("Open a fresh review link.",403);
    const {options}=await gate.json();
    if (!options) return page('<a href="/passkey">Set up your owner passkey</a> before approving.',428);
    return interactivePage('<h1>'+(save?"Save this memory?":"Mark these items complete?")+'</h1>'+
      '<p>Review the exact request. Close this tab to leave it unapproved.</p>'+
      '<pre style="white-space:pre-wrap;unicode-bidi:plaintext">'+escape(view)+'</pre>',
      save?"Approve save":"Approve completion",options,false,body);
  }
  if (gate) return gate;
  try {
    const assertion=JSON.parse(request.headers.get("x-tbrain-passkey"));
    const res=await fetch(writer+"/commit",{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
      headers:{"Content-Type":"application/json"},body:JSON.stringify({entry,assertion})});
    if (!res.ok) throw Error();
    const receipt=await res.json();
    if (!/^[a-f0-9]{64}$/.test(receipt.head)) throw Error();
    return page((receipt.replayed?"Already applied.":"Approved and applied.")+" Receipt "+escape(input.request_id)+
      "<p>History checkpoint "+receipt.head+"</p>");
  } catch {
    return page("Could not confirm this change. Check the original receipt.",503);
  }
}
