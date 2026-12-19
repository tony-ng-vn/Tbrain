import { readFile } from "node:fs/promises";
export const env = { VERCEL: "1", TBRAIN_ORIGIN: "https://private.example", TBRAIN_OWNER: "123",
  TBRAIN_SECRET: "x".repeat(48), GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret" };
export const request = (path, headers = {}, method = "GET") => new Request(env.TBRAIN_ORIGIN + path, { headers, method });

// Use the production table definitions without creating cluster-wide roles.
export async function createAccessTables(client) {
  for (const [name, grants] of [["access","grant usage"], ["sessions","grant select"]]) {
    const sql = await readFile(new URL("../../scripts/cloud-"+name+".sql", import.meta.url), "utf8");
    const end = sql.indexOf(grants);
    if (end < 0) throw Error("Missing permission boundary in cloud-"+name+".sql");
    await client.query(sql.slice(0,end)+"commit;");
  }
}
