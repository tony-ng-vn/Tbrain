import { metadata } from "@/lib/cloud-oauth.mjs";

export function GET(request: Request) {
  const origin = process.env.TBRAIN_ORIGIN;
  const path = new URL(request.url).pathname;
  if (origin && path === "/.well-known/oauth-authorization-server") return Response.json(metadata(origin));
  if (origin && ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/api/mcp"].includes(path)) {
    return Response.json({ resource: origin + "/api/mcp", authorization_servers: [origin], scopes_supported: metadata(origin).scopes_supported });
  }
  return new Response(null, { status: 404 });
}
