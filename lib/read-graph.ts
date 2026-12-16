import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import type { Pool } from "pg";

const sql = readFileSync(join(process.cwd(), "lib/read-graph.sql"), "utf8");

function start(url: string) {
  const child = spawn(join(process.cwd(), "target/release/tbrain-graph"), [], {
    env: { DATABASE_URL: url, NODE_ENV: process.env.NODE_ENV },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  child.on("error", () => child.stdout.destroy());
  child.stdin.on("error", () => child.kill());
  // Let Node exit naturally between requests. The child exits on stdin EOF.
  child.unref();
  for (const pipe of [child.stdin, child.stdout]) if (pipe instanceof Socket) pipe.unref();
  return { child, closed, url, chunks: child.stdout[Symbol.asyncIterator]() };
}

type State = { worker?: ReturnType<typeof start>; tail: Promise<void>; queued: number };
const shared = globalThis as typeof globalThis & { tbrainGraphReader?: State };
const state: State = shared.tbrainGraphReader ??= { tail: Promise.resolve(), queued: 0 };

export async function closeGraphReader() {
  const worker = state.worker;
  if (!worker) return;
  state.worker = undefined;
  worker.child.ref();
  worker.child.stdin.end();
  await worker.closed;
}

async function request(url: string, deadline: number, command: Buffer, limit: number): Promise<string> {
  if (state.worker && state.worker.url !== url) await closeGraphReader();
  // A pooled socket may have gone away since the previous read. Only a
  // read on an existing worker gets one retry, within the original deadline.
  const attempts = state.worker ? 2 : 1;
  for (let i = 0; i < attempts && Date.now() < deadline; i++) {
    const worker = state.worker ??= start(url);
    const timer = setTimeout(() => worker.child.kill("SIGKILL"), deadline - Date.now());
    try {
      worker.child.stdin.write(command);
      const parts: Buffer[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await worker.chunks.next();
        if (done) break;
        size += value.length;
        if (size > limit + 1) throw new Error("Graph response too large");
        parts.push(value);
        if (value.at(-1) === 10) return Buffer.concat(parts, size).toString("utf8", 0, size - 1);
      }
    } catch {
      worker.child.kill();
    } finally {
      clearTimeout(timer);
    }
    state.worker = undefined;
  }
  throw new Error("Rust graph reader unavailable");
}

export async function readGraph(db: Pick<Pool, "query">, env = process.env): Promise<string> {
  if (env.TBRAIN_GRAPH_READER !== "rust") {
    const { rows } = await db.query(sql);
    return rows[0].graph;
  }
  return read(env.DATABASE_URL, Buffer.from("G"), 128 * 1024 * 1024);
}

export async function readRustContext(query: string, env = process.env) {
  // Keep the search off the command line. Count UTF-8 bytes, not JS code units.
  const size = Buffer.byteLength(query);
  if (size > 8192) throw new Error("Context query too large");
  const command = Buffer.alloc(3 + size);
  command.write("C");
  command.writeUInt16BE(size, 1);
  command.write(query, 3);
  return JSON.parse(await read(env.DATABASE_URL, command, 128 * 1024));
}

async function read(url: string | undefined, command: Buffer, limit: number) {
  if (!url || state.queued >= 32) throw new Error("Rust graph reader unavailable");
  // One response at a time. Never reuse a pre-save result for a later refresh.
  const deadline = Date.now() + 30_000;
  state.queued++;
  const pending = state.tail.then(() => request(url, deadline, command, limit));
  state.tail = pending.then(() => {}, () => {});
  try { return await pending; }
  finally { state.queued--; }
}
