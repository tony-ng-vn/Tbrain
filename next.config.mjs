/** @type {import("next").NextConfig} */
const nextConfig = {
  serverExternalPackages: ["@huggingface/transformers"],
  outputFileTracingExcludes: { "/api/*": ["node_modules/@huggingface/**", "node_modules/onnxruntime*/**"] },
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "same-origin" },
      { key: "X-Content-Type-Options", value: "nosniff" },
    ] }];
  },
  // Dev is browsed via 127.0.0.1 as well as localhost; without this Next blocks
  // its own dev scripts for that origin and the page loses all interactivity.
  allowedDevOrigins: ["127.0.0.1"],
};

export default nextConfig;
