import { createHash } from "node:crypto";
import { z } from "zod";
import { renderEpisode } from "../scripts/lib/session-parser.mjs";
import { syncSession } from "../scripts/lib/session-sync.mjs";

const packet = z.strictObject({
  session:z.string().regex(/^[a-zA-Z0-9._-]{1,200}$/),
  context:z.string().max(4096),
  turns:z.array(z.strictObject({
    speaker:z.enum(["tony","assistant"]), text:z.string().trim().min(1),
    ts:z.iso.datetime({offset:true}).nullable(),
    omittedBefore:z.number().int().nonnegative().optional()
  })).min(1).max(20000)
});
const reply = (status, body={}) => Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const limit = 4 * 1024 * 1024;

export async function uploadSession(request, pool, write=syncSession) {
  const token = request.headers.get("authorization")?.match(/^Bearer ([-\w]{43})$/i)?.[1];
  if (!token || request.headers.has("origin")) return reply(401);
  let client;
  try {
    const hash = createHash("sha256").update(token).digest("hex");
    const {rows:[grant]} = await pool.query(
      "select source_id from tbrain_access.upload_keys where digest=$1 and not revoked and expires>now()", [hash]);
    if (!grant) return reply(401);
    if (Number(request.headers.get("content-length")) > limit) return reply(413);
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > limit) return reply(413);
    let value;
    try { value = packet.parse(JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(bytes))); }
    catch { return reply(400); }
    const {raw,spans} = renderEpisode(value.turns);
    client = await pool.connect();
    const result = await write(client,"public",{
      source_id:grant.source_id,source_locator:value.session,raw,
      // Uploads have no filesystem identity. Content and source determine replay.
      file_size:Buffer.byteLength(raw),file_mtime_ms:0,thread_context:value.context,
      evidence:spans.map((s,i)=>({speaker:s.speaker,quote:s.text,occurred_at:s.ts,
        start_offset:s.start,end_offset:s.end,omitted_before:value.turns[i].omittedBefore ?? 0}))
    });
    client.release();
    client = null;
    return reply(200,{state:result.state,replayed:result.replayed,added:result.evidence_count,seen:result.seen_count});
  } catch (error) {
    client?.release(true);
    return reply(error.code==="excluded"?403:503);
  }
}
