import { NextRequest, NextResponse } from "next/server";
import { cloudAuth } from "./lib/cloud-auth.mjs";

// Route handlers also authorize every read and write. Only discovery and
// the separately authenticated MCP, session upload and OAuth transports bypass browser auth.
export function proxy(request: NextRequest) {
  const auth = cloudAuth();
  if (!auth.hosted) return NextResponse.next();
  const path = request.nextUrl.pathname;
  if (path.startsWith("/api/") && path !== "/api/mcp" && path !== "/api/session" && !path.startsWith("/api/auth/")) {
    const denial = auth.deny(request);
    if (denial) return denial;
  }
  if (path !== "/" && path !== "/agents") return NextResponse.next();
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64");
  const policy = [
    "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'",
    "script-src 'self' 'nonce-" + nonce + "' 'strict-dynamic'",
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "worker-src 'self' blob:",
    "connect-src 'self'", "form-action 'self' https://github.com",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = { matcher: ["/", "/agents", "/api/:path*"] };
