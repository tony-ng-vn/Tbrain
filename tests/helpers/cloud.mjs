export const env = { VERCEL: "1", TBRAIN_ORIGIN: "https://private.example", TBRAIN_OWNER: "123",
  TBRAIN_SECRET: "x".repeat(48), GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret" };
export const request = (path, headers = {}, method = "GET") => new Request(env.TBRAIN_ORIGIN + path, { headers, method });
