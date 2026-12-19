import { createHash, randomBytes } from "node:crypto";
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { importArchive } from "../scripts/brain.mjs";
import { digest, prepareTransfer, sourceIsAllowed } from "../scripts/lib/tbrain-transfer.mjs";
import { addMemoryNode, completeMemoryNodes } from "../scripts/lib/memory-writes.mjs";

const root = "0".repeat(64);
async function latest(db) {
  return (await db.query("select head from tbrain_access.journal order by seq desc limit 1")).rows[0]?.head ?? root;
}

// Signed envelope includes a random salt, server expiry and previous head.
// WebAuthn signs the challenge itself, independent of mutable session rows.
export async function memoryChallenge(db, details, expires) {
  const salt = randomBytes(32);
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(Math.min(expires,Date.now()+300000)));
  const prefix = Buffer.concat([salt,time,Buffer.from(await latest(db),"hex")]);
  return encode(prefix,details);
}
function encode(prefix,details) {
  const hash = digest(["tbrain-memory-v1",prefix.toString("hex"),details]);
  return Buffer.concat([prefix,Buffer.from(hash,"hex")]).toString("base64url");
}

async function authenticate(entry,assertion,key,origin,previous,live) {
  const {challenge,response} = assertion;
  const bytes = Buffer.from(challenge,"base64url");
  if (bytes.length!==104 || response.id!==key.id ||
      bytes.subarray(40,72).toString("hex")!==previous ||
      encode(bytes.subarray(0,72),entry)!==challenge ||
      (live && Number(bytes.readBigUInt64BE(32))<=Date.now())) throw Error("Invalid approval");
  const result = await verifyAuthenticationResponse({response,expectedChallenge:challenge,
    expectedOrigin:origin,expectedRPID:new URL(origin).hostname,requireUserVerification:true,
    credential:{id:key.id,publicKey:new Uint8Array(key.public_key),counter:0}});
  if (!result.verified || !result.authenticationInfo.userVerified) throw Error("Invalid signature");
  return digest([challenge,response.response.signature]);
}

// Call with an independently trusted key and last known head, never values supplied by a dump.
export async function verifyHistory(rows,key,origin,checkpoint=root) {
  let previous=root, found=checkpoint===root;
  for (const {entry,assertion,head} of rows) {
    previous=await authenticate(entry,assertion,key,origin,previous,false);
    if (previous!==head) throw Error("Changed history");
    if (previous===checkpoint) found=true;
  }
  if (!found) throw Error("Missing checkpoint");
  return previous;
}

// Sign both the supplied and filtered packet. Never copy source text into the journal.
export function archiveEntry(transfer,session,grant=null) {
  const {digest,stored_digest}=prepareTransfer(transfer);
  return {action:"archive",session,grant,input:{digest,stored_digest}};
}

export async function commitSigned(pool,schema,{entry,assertion,transfer},origin,pin,config={}) {
  const {action,input,grant}=entry;
  const archive=action==="archive";
  if (archive) {
    if (config.allowCapture!==true || !sourceIsAllowed(transfer?.source_id,config.allowedSourceIds) ||
        !/^[a-f0-9]{64}$/.test(entry.session) || (grant!==null && !/^[a-f0-9]{64}$/.test(grant)) ||
        digest(entry)!==digest(archiveEntry(transfer,entry.session,grant))) throw Error("Invalid archive");
  } else if (!["remember","mark_complete"].includes(action) || !input.request_id) throw Error("Invalid operation");
  const key=(await pool.query("select id,public_key from tbrain_access.passkeys where active")).rows[0];
  if (!key || createHash("sha256").update(key.public_key).digest("hex")!==pin) throw Error("Wrong owner");
  const previous=await latest(pool);
  const head=await authenticate(entry,assertion,key,origin,previous,true);
  const client=await pool.connect();
  try {
    const check=async()=>{
      if (archive && !(await client.query("select 1 from tbrain_access.sessions where digest=$1 and expires>now()",[entry.session])).rowCount)
        throw Error("Expired session");
      if ((!archive || grant!==null) && !(await client.query(
        `select 1 from tbrain_access.grants where digest=$1 and not revoked and expires>now() ${archive?"":"and client_id is null"}`,[grant])).rowCount)
        throw Error("Expired access");
    };
    const record=async()=>{
      await client.query("select pg_advisory_xact_lock(478522132)");
      if (previous!==await latest(client)) throw Error("Stale approval");
      await check();
      await client.query("insert into tbrain_access.journal(head,entry,assertion) values ($1,$2,$3)",[head,entry,assertion]);
    };
    if (archive) {
      const receipt=await importArchive(client,schema,transfer,{...config,signedImport:{check,record}});
      return {receipt_id:receipt.id,replayed:receipt.replayed,head:receipt.replayed?await latest(client):head};
    }
    const result=action==="remember"
      ? await addMemoryNode(client,schema,input,{infer:false,record})
      : await completeMemoryNodes(client,schema,input,{record});
    return {replayed:result.replayed,head:result.replayed?await latest(client):head};
  } finally {client.release();}
}
