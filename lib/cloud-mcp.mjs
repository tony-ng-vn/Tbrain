import { agentWrites } from "./agent-write.mjs";
import { ownerImportConfigured } from "./owner-import-config.mjs";
import { proposals } from "./approval.mjs";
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
  const key = request.headers.get("authorization")?.match(/^Bearer ((?:w\.)?[-\w]{43})$/i)?.[1];
  if (!key) return deny();
  const {rows} = await pool.query("select client_id from tbrain_access.grants where digest=$1 and expires>now() and not revoked", [digest(key)]);
  if (!rows.length) return deny();
  if (request.method !== "POST") return new Response(null, {status:405,headers:{Allow:"POST"}});
  const write=key.startsWith("w.") && ownerImportConfigured(env);
  const canPropose = !write && rows[0].client_id === null;
  const config = tbrainRuntimeConfig({TBRAIN_MEMORY_ACCESS:"read", TBRAIN_ALLOWED_SOURCE_IDS:env.TBRAIN_ALLOWED_SOURCE_IDS,
    TBRAIN_ALLOW_CAPTURE:"0"});
  if (!searchCaches.has(pool)) searchCaches.set(pool, new Map());
  const services = productionTbrainServices(config, {cacheSources:false, searchCache: searchCaches.get(pool), pool: {
    async withClient(fn) {
      const client = await pool.connect();
      try { const result = await fn(client); client.release(); return result; }
      catch (error) { client.release(true); throw error; }
    },
  }});
  // Never construct direct memory writers for remote agents, including legacy grants.
  const agent = proposals(env,digest(key));
  if (canPropose) Object.assign(services, agent);
  config.ownerImport = ownerImportConfigured(env) ? "passkey_required" : "paused";
  if (write) {
    Object.assign(services,agentWrites(env.TBRAIN_WRITER_ORIGIN,key));
    config.memory="write";
    config.allowCapture=true;
    delete config.ownerImport;
  } else if (config.ownerImport==="passkey_required") {
    services.archiveReview = agent.archive;
    config.importUrl = origin+"/archive";
  }
  const status = services.archiveStatus;
  services.archiveStatus = async () => ({ ...await status(), transport:"streamable_http",
    availability:"on demand", retrieval:"Text search with cited episode context" });
  const server = createTbrainServer(services, canPropose ? {...config,memory:"write"} : config);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse:true });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    response.headers.set("Cache-Control","no-store");
    return response;
  } finally { await server.close(); }
}
