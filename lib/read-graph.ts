import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import type { Pool } from "pg";

const sql = readFileSync(join(process.cwd(), "lib/read-graph.sql"), "utf8");

type Mode = "graph" | "story";

function start(url: string, mode: Mode) {
  const child = spawn(join(process.cwd(), `target/release/tbrain-${mode}`), [], {
    env: { DATABASE_URL: url, NODE_ENV: process.env.NODE_ENV,
      TBRAIN_STORY_WRITER: mode === "story" ? "rust" : undefined },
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
const shared = globalThis as typeof globalThis & { tbrainWorkers?: Record<Mode, State> };
const queue = (): State => ({ tail: Promise.resolve(), queued: 0 });
const workers = shared.tbrainWorkers ??= { graph: queue(), story: queue() };

export async function closeGraphReader() {
  await close(workers.graph);
}

export async function closeStoryWriter() {
  await close(workers.story);
}

async function close(state: State) {
  const worker = state.worker;
  if (!worker) return;
  state.worker = undefined;
  worker.child.ref();
  worker.child.stdin.end();
  await worker.closed;
}

async function request(mode: Mode, url: string, deadline: number, command: Buffer, limit: number): Promise<string> {
  const state = workers[mode];
  if (state.worker && state.worker.url !== url) await close(state);
  // A pooled socket may have gone away since the previous read. Only a
  // read on an existing worker gets one retry, within the original deadline.
  const attempts = mode === "graph" && state.worker ? 2 : 1;
  for (let i = 0; i < attempts && Date.now() < deadline; i++) {
    const worker = state.worker ??= start(url, mode);
    const timer = setTimeout(() => worker.child.kill("SIGKILL"), deadline - Date.now());
    try {
      worker.child.stdin.write(command);
      const parts: Buffer[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await worker.chunks.next();
        if (done) break;
        size += value.length;
        if (size > limit + 1) throw new Error("Response too large");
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
  throw new Error("Rust worker unavailable");
}

export async function readGraph(db: Pick<Pool, "query">, env = process.env): Promise<string> {
  if (env.TBRAIN_GRAPH_READER !== "rust") {
    const { rows } = await db.query(sql);
    return rows[0].graph;
  }
  return send("graph", env.DATABASE_URL, Buffer.from("G"), 128 * 1024 * 1024);
}

export async function readRustContext(query: string, env = process.env) {
  // Keep the search off the command line. Count UTF-8 bytes, not JS code units.
  const size = Buffer.byteLength(query);
  if (size > 8192) throw new Error("Context query too large");
  const command = Buffer.alloc(3 + size);
  command.write("C");
  command.writeUInt16BE(size, 1);
  command.write(query, 3);
  return JSON.parse(await send("graph", env.DATABASE_URL, command, 128 * 1024));
}

// A separate writer process can never take the reader's reconnect-and-retry path.
// A lost response may follow a successful commit.
export async function writeRustStory(payload: string) {
  if (process.env.TBRAIN_STORY_WRITER !== "rust" || payload.includes("\n")) throw new Error("Invalid write");
  const reply = await send("story", process.env.DATABASE_URL, Buffer.from(payload + "\n"), 128 * 1024 * 1024);
  if (reply === "23503" || reply === "23514") throw Object.assign(new Error("Rejected story"), { code: reply });
  return reply;
}

async function send(mode: Mode, url: string | undefined, command: Buffer, limit: number) {
  const state = workers[mode];
  if (!url || state.queued >= 32) throw new Error("Rust worker unavailable");
  // One response at a time. Never reuse a pre-save result for a later refresh.
  const deadline = Date.now() + 30_000;
  state.queued++;
  const pending = state.tail.then(() => request(mode, url, deadline, command, limit));
  state.tail = pending.then(() => {}, () => {});
  try { return await pending; }
  finally { state.queued--; }
}
