import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createTbrainTestDatabase } from "./tbrain-database.mjs";

export const offline = "postgresql://invalid:invalid@127.0.0.1:1/unavailable";
const environment = url => ({
  PATH: process.env.PATH, DATABASE_URL: url, DATABASE_URL_DEV: url, BRAIN_SCHEMA: "brain_dev",
  TBRAIN_TRACE: "0", TBRAIN_ALLOW_CAPTURE: "0", TBRAIN_ALLOWED_SOURCE_IDS: "",
});
const client = () => new Client({ name: "synthetic-test", version: "1" });

function tools(connection) {
  async function call(name, args = {}, error) {
    const reply = await connection.callTool({ name, arguments: args });
    const text = reply.content[0].text;
    assert.equal(Boolean(reply.isError), Boolean(error), name + ": " + text);
    if (error instanceof RegExp) return assert.match(text, error);
    if (error === true) return reply;
    const data = JSON.parse(text);
    assert.deepEqual(reply.structuredContent, data);
    if (error) assert.equal(data.error.code, error, name);
    return data;
  }
  return { call, list: async () => (await connection.listTools()).tools, instructions: connection.getInstructions() };
}

export async function connect(t, server) {
  const connection = client();
  t.after(() => connection.close());
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), connection.connect(a)]);
  return tools(connection);
}

// Register one cleanup hook so each child releases its connection before dropping the disposable database.
export async function sandbox(t, { storage = true } = {}) {
  const db = storage ? await createTbrainTestDatabase() : null;
  const env = environment(db?.url ?? offline);
  const clients = new Set();
  t.after(async () => {
    try { await Promise.all([...clients].map(connection => connection.close())); }
    finally { await db?.close(); }
  });
  async function start(script, extra = {}) {
    const connection = client();
    clients.add(connection);
    const transport = new StdioClientTransport({
      command: process.execPath, args: [`scripts/${script}.mjs`], stderr: "pipe", env: { ...env, ...extra },
    });
    let errors = "";
    transport.stderr.on("data", chunk => { errors += chunk; });
    await connection.connect(transport);
    async function close() {
      await connection.close();
      clients.delete(connection);
    }
    return { ...tools(connection), close, pid: transport.pid, stderr: () => errors };
  }
  const options = input => ({ env, input: JSON.stringify(input), timeout: 20000, encoding: "utf8", stdio: "pipe" });
  const cli = (verb, input, ...args) => JSON.parse(execFileSync(process.execPath,
    ["scripts/brain.mjs", verb, ...args, "--json-errors"], options(input)));
  const portable = (args, extra = {}) => JSON.parse(execFileSync(process.execPath,
    ["scripts/tbrain.mjs", ...args], { ...options(), env: { ...env, ...extra } }));
  function concurrent(verb, input) {
    return new Promise((resolve, reject) => {
      const child = execFile(process.execPath, ["scripts/brain.mjs", verb, "--json-errors"], options(), (error, stdout) => {
        if (error) return reject(error);
        try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
      });
      child.stdin.end(JSON.stringify(input));
    });
  }
  const sql = async (query, ...args) => (await db.client.query(query, args)).rows;
  return { db, env, sql, start, cli, concurrent, portable };
}
