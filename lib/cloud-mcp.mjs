import { z } from "zod";
import { relatedEvidence } from "./cloud-search.mjs";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createTbrainServer, productionTbrainServices, tbrainRuntimeConfig } from "../scripts/tbrain-mcp.mjs";
import { createHash, randomBytes } from "node:crypto";

export const digest = token => createHash("sha256").update(token).digest("hex");
export const randomToken = () => randomBytes(32).toString("base64url");
export const privateHeaders = { "Cache-Control":"private, no-store", "Referrer-Policy":"no-referrer" };

const searchCaches = new WeakMap();

export async function remoteMcp(request, pool, env = process.env) {
  const origin = env.TBRAIN_ORIGIN;
  const deny = () => new Response(null, { status:401, headers:{ ...privateHeaders,
    "WWW-Authenticate": 'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource/api/mcp"' } });
  if (!origin || (request.headers.has("origin") && request.headers.get("origin") !== origin)) return deny();
  const key = request.headers.get("authorization")?.match(/^Bearer ([-\w]{43})$/i)?.[1];
  if (!key) return deny();
  const {rows} = await pool.query("select capture,memory_write,client_id from tbrain_access.grants where digest=$1 and expires>now() and not revoked", [digest(key)]);
  if (!rows.length) return deny();
  if (request.method !== "POST") return new Response(null, {status:405,headers:{Allow:"POST"}});
  const canWrite = rows[0].client_id === null && rows[0].memory_write === true;
  const config = tbrainRuntimeConfig({TBRAIN_MEMORY_ACCESS:canWrite ? "write" : "read", TBRAIN_ALLOWED_SOURCE_IDS:env.TBRAIN_ALLOWED_SOURCE_IDS,
    TBRAIN_ALLOW_CAPTURE:rows[0].capture ? env.TBRAIN_ALLOW_CAPTURE : "0"});
  if (!searchCaches.has(pool)) searchCaches.set(pool, new Map());
  const services = productionTbrainServices(config, {cacheSources:false, searchCache: searchCaches.get(pool), pool: {
    async withClient(fn) {
      const client = await pool.connect();
      try { const result = await fn(client); client.release(); return result; }
      catch (error) { client.release(true); throw error; }
    },
  }, embedQuery: async () => { throw new Error("Text-only cloud retrieval"); }});
  const status = services.archiveStatus;
  services.archiveStatus = async () => ({ ...await status(), transport:"streamable_http",
    availability:"on demand", retrieval:"Text recall plus related_evidence for indexed passages" });
  const server = createTbrainServer(services, config);
  server.registerTool("related_evidence", {
    description:"Find up to five vector neighbors of an indexed passage across the archive. Use read_evidence for source and revision before citing. Unindexed material is still searchable by keyword.",
    inputSchema:{id:z.uuid()}, annotations:{readOnlyHint:true,destructiveHint:false}
  },async ({id}) => {
    try {
      const data = await relatedEvidence(pool,id);
      return { content:[{type:"text",text:JSON.stringify(data)}], structuredContent:data };
    } catch {
      return {isError:true,content:[{type:"text",text:"Related passages unavailable."}]};
    }
  });
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse:true });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    response.headers.set("Cache-Control","no-store");
    return response;
  } finally { await server.close(); }
}
