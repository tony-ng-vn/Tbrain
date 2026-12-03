import { makePool } from "../../scripts/brain.mjs";
import { searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { createHandler } from "./handler.mjs";

const connectionString = process.env.TBRAIN_READONLY_DATABASE_URL;
const fixture = process.env.TBRAIN_MCP_FIXTURE === "1";
const pool = connectionString && !fixture ? makePool({
  connectionString,
  max: 2,
  connectionTimeoutMillis: 4000,
  query_timeout: 8000,
}) : null;

pool?.on("error", () => {
  console.error("Tbrain archive database idle connection failed.");
});

async function search(input) {
  if (fixture) {
    return {
      state: "fixture",
      exhaustive: false,
      hits: input.query.toLowerCase().includes("fixture") ? [
        { text: "A synthetic Tbrain archive fixture.", trust: "unratified_evidence" },
      ] : [],
    };
  }
  if (!pool) throw new Error("Archive storage is unavailable.");
  return searchArchive(pool, process.env.TBRAIN_READONLY_SCHEMA || "public", input);
}

const archiveSearchFunction = {
  fetch: createHandler({ token: process.env.TBRAIN_MCP_TOKEN, search }),
};

export default archiveSearchFunction;
