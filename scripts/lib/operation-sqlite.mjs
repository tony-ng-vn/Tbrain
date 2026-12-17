// Only the worker waits for durable commits. The MCP event loop can still
// time out an unresponsive disk and drain accepted requests on EOF.
import { Worker, parentPort, workerData } from "node:worker_threads";
import { closeSync, constants, fsyncSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";

let worker;
const pending = [];
export function events(directory, request) {
  if (pending.length >= 256) throw new Error("Trace queue full");
  if (!worker) {
    const w = new Worker(new URL(import.meta.url), { env: {}, execArgv: [], workerData: "operation-journal" });
    worker = w;
    w.on("message", ({ ok, value }) => {
      const { resolve, reject } = pending.shift();
      if (!pending.length) w.unref();
      if (ok) resolve(value);
      else reject(new Error("Trace storage unavailable"));
    });
    w.on("error", () => {}); // Exit rejects all outstanding requests.
    w.on("exit", () => {
      worker = undefined;
      for (const task of pending.splice(0)) task.reject(new Error("Trace worker stopped"));
    });
  }
  return new Promise((resolve, reject) => {
    worker.postMessage({ directory, ...request });
    pending.push({ resolve, reject });
    worker.ref();
  });
}

if (workerData === "operation-journal") {
  const { DatabaseSync } = await import("node:sqlite");
  let current;
  function connection(directory, create) {
    const path = join(directory, "events.sqlite");
    let file;
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const info = lstatSync(path + suffix, { throwIfNoEntry: false });
      if (info && (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077) ||
          (process.getuid && info.uid !== process.getuid()))) throw new Error();
      if (!suffix) file = info;
    }
    if (current?.path === path && file?.ino === current.ino && file.dev === current.dev) return current.db;
    current?.db.close();
    current = null;
    if (!file) {
      if (!create) return null;
      try { closeSync(openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)); }
      catch (error) { if (error.code !== "EEXIST") throw error; return connection(directory, false); }
      file = lstatSync(path);
    }
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA busy_timeout=700; PRAGMA trusted_schema=OFF; PRAGMA fullfsync=ON; PRAGMA synchronous=FULL");
      if (db.prepare("PRAGMA journal_mode=WAL").get().journal_mode !== "wal") throw new Error();
      db.exec("CREATE TABLE IF NOT EXISTS events(id TEXT, kind TEXT, data TEXT NOT NULL, PRIMARY KEY(id,kind)) WITHOUT ROWID");
      const fd = openSync(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { fsyncSync(fd); } finally { closeSync(fd); }
      current = { db, path, ino: file.ino, dev: file.dev };
      return db;
    } catch (error) { db.close(); throw error; }
  }
  function decode(row) {
    if (!["start", "input", "finish", "delivery"].includes(row.kind) ||
        Buffer.byteLength(row.data) > 128 * 1024) throw new Error();
    return JSON.parse(row.data);
  }
  function run({ directory, id, kind, text, after, limit, ids }) {
    const db = connection(directory, kind === "start");
    if (!db) return null;
    if (limit) return db.prepare("SELECT id FROM events WHERE kind='start' AND id>? ORDER BY id LIMIT ?")
      .all(after ?? "", limit).map(row => row.id);
    if (ids) {
      const grouped = new Map(ids.map(key => [key, {}]));
      const rows = db.prepare("SELECT id,kind,data FROM events WHERE id IN (SELECT value FROM json_each(?))");
      for (const row of rows.iterate(JSON.stringify(ids))) grouped.get(row.id)[row.kind] = decode(row);
      return ids.map(key => grouped.get(key));
    }
    if (!kind) {
      const rows = db.prepare("SELECT kind,data FROM events WHERE id=?").all(id);
      if (!rows.length) return null;
      return Object.fromEntries(rows.map(row => [row.kind, decode(row)]));
    }
    db.prepare("INSERT INTO events(id,kind,data) VALUES (?,?,?)").run(id, kind, text);
    return true;
  }
  // Delivery is observed after send. A following start can share its sync,
  // but neither record is acknowledged until the single statement commits.
  let delivery, timer;
  const reply = value => parentPort.postMessage({ ok: true, value });
  function flush() {
    const event = delivery;
    delivery = null;
    try { reply(run(event)); }
    catch { parentPort.postMessage({ ok: false }); }
  }
  parentPort.on("message", request => {
    if (delivery) {
      clearTimeout(timer);
      if (request.kind === "start" && request.directory === delivery.directory) {
        try {
          const db = connection(request.directory, false);
          const rows = db.prepare("INSERT INTO events VALUES (?, 'delivery', ?), (?, 'start', ?) ON CONFLICT DO NOTHING RETURNING kind")
            .all(delivery.id, delivery.text, request.id, request.text);
          delivery = null;
          for (const kind of ["delivery", "start"]) reply(rows.some(row => row.kind === kind));
        } catch {
          delivery = null;
          parentPort.postMessage({ ok: false });
          parentPort.postMessage({ ok: false });
        }
        return;
      }
      flush();
    }
    if (request.kind === "delivery") {
      delivery = request;
      timer = setTimeout(flush, 2);
      return;
    }
    try { reply(run(request)); }
    catch { parentPort.postMessage({ ok: false }); }
  });
}
