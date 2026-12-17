import test from "node:test";
import assert from "node:assert/strict";
import { createTbrainServer, productionTbrainServices, tbrainRuntimeConfig } from "../scripts/tbrain-mcp.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { connect, sandbox } from "./helpers/transport.mjs";

const transfer = fixture();
const source = transfer.source_id;
const id = "22222222-2222-4222-8222-222222222222";
const config = { allowCapture: true, allowedSourceIds: [source] };
const reads = ["get_node", "index_status", "prepare_capture", "read_archive", "read_evidence", "read_receipt",
  "read_source", "recall", "search_archive", "status", "transfer_format", "validate_transfer"];
const echo = input => input;

test("read-only discovery, evidence instructions, source reads and bounded search", async t => {
  const { call, list, instructions } = await connect(t, createTbrainServer({
    readSource: echo, readArchive: echo, searchArchive: echo, recall: () => ({ state: "missing", hits: [] }),
  }));
  const tools = await list();
  assert.deepEqual(tools.map(tool => tool.name).sort(), reads);
  assert.equal(tools.find(tool => tool.name === "get_node").annotations.readOnlyHint, true);
  for (const phrase of [/unratified|provisional/, /date range/i, /reminder automations/i, /get_node/]) assert.match(instructions, phrase);
  await call("archive_day", { transfer }, true);
  const format = await call("transfer_format");
  assert.equal(format.format, "tbrain.transfer.v1");
  assert.equal(format.saved, false);
  assert.ok(format.schema.properties.messages);
  await call("recall", { question: "a clue" });
  const sourcePage = { id, offset: 12, limit: 50 }, page = { id, offset: 10, limit: 5 };
  assert.deepEqual(await call("read_source", sourcePage), sourcePage);
  assert.deepEqual(await call("read_archive", page), { ...page, text_offset: 0, text_limit: 4000 });
  const { from, until, limit, offset } = await call("search_archive", { query: "possibility" });
  assert.equal((await call("search_archive", { query:"two clues",mode:"episodes" })).mode,"episodes");
  assert.deepEqual({ from, until, limit, offset }, { from: null, until: null, limit: 10, offset: 0 });
  assert.equal((await call("search_archive",{query:"x",mode:"episodes",per_episode:3})).per_episode,3);
  for (const invalid of [{ per_episode:2 }, { mode:"episodes",per_episode:6 }, { limit: 21 }, { offset: -1 }, { from: "last week" }]) {
    await call("search_archive", { query: "x", ...invalid }, true);
  }
});

test("only runtime consent authorizes writes, and rejected packets never reach storage", async t => {
  const seen = [];
  const archiveDay = packet => { seen.push(packet); return { receipt_id: id }; };
  const { call, list, instructions } = await connect(t, createTbrainServer({ archiveDay }, config));
  const tools = await list();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ["archive_day", ...reads]);
  assert.match(instructions, /call transfer_format before archive_day/i);
  assert.match(tools.find(tool => tool.name === "archive_day").description, /authorized_source_ids/i);
  assert.equal((await call("archive_day", { transfer })).receipt_id, id);
  await call("archive_day", { transfer: { ...transfer, source_id: id } }, "unauthorized");
  for (const invalid of [{ authorized: true }, { coverage: { ...transfer.coverage, completeness: "complete" } }]) {
    await call("archive_day", { transfer: { ...transfer, ...invalid } }, true);
  }
  assert.deepEqual(seen, [transfer]);
});

test("safe errors preserve failure classes while hiding private details", async t => {
  const node = { id, raw: "  exact original words  ", body: "Readable words.", status: "active", due_at: null };
  const error = new Error("private postgresql://password@host /Users/private");
  const fail = () => { throw error; };
  const { call } = await connect(t, createTbrainServer({ getNode: key => key === id ? node : fail(), readReceipt: fail }));
  assert.deepEqual(await call("get_node", { id }), node);
  await call("get_node", { id: "bad-id" }, true);
  for (const code of ["conflict", "excluded", "not_found", "unauthorized", "invalid", "unavailable", "23505"]) {
    error.code = code;
    const failure = await call("read_receipt", { id }, code === "23505" ? "unavailable" : code);
    assert.doesNotMatch(JSON.stringify(failure), /private|postgresql|password|Users/);
  }
  error.code = "not_found";
  assert.doesNotMatch(JSON.stringify(await call("get_node", { id: source }, "not_found")), /private/);
});

test("runtime capture requires opt-in and valid source IDs before database access", async t => {
  assert.throws(() => tbrainRuntimeConfig({ TBRAIN_MEMORY_ACCESS: "admin" }), /Invalid Tbrain memory/);
  assert.equal(productionTbrainServices(config).remember, undefined);
  assert.equal(productionTbrainServices({ memory: "read" }).markComplete, undefined);
  assert.equal(productionTbrainServices({ memory: "write" }).remember instanceof Function, true);
  assert.deepEqual(tbrainRuntimeConfig({}), { allowCapture: false, allowedSourceIds: [] });
  assert.equal(tbrainRuntimeConfig({ TBRAIN_ALLOW_CAPTURE: "true" }).allowCapture, false);
  assert.deepEqual(tbrainRuntimeConfig({ TBRAIN_ALLOW_CAPTURE: "1", TBRAIN_ALLOWED_SOURCE_IDS: ` ${source},${source} ` }), config);
  assert.throws(() => tbrainRuntimeConfig({ TBRAIN_ALLOWED_SOURCE_IDS: "invalid" }), /source configuration is invalid/i);
  const { start } = await sandbox(t, { storage: false });
  const server = await start("tbrain-mcp", { TBRAIN_ALLOW_CAPTURE: "1" });
  assert.deepEqual((await server.list()).map(tool => tool.name).sort(),
    ["archive_day", ...reads, "list_traces", "read_trace", "report_outcome", "trace_status", "trace_summary"].sort());
  await server.call("archive_day", { transfer }, "unauthorized");
  assert.equal(server.stderr(), "");
});

test("only authorized capture borrows a connection and storage messages stay private", async t => {
  const query = () => { throw Object.assign(new Error("private reason"), { code: "excluded" }); };
  const pool = { withClient: t.mock.fn(fn => fn({ query })) };
  const services = productionTbrainServices(config, { pool });
  await assert.rejects(services.archiveDay(transfer), error => {
    assert.doesNotMatch(error.message, /private/);
    return error.code === "excluded";
  });
  await assert.rejects(services.archiveDay({ ...transfer, source_id: id }), { code: "unauthorized" });
  const disabled = productionTbrainServices({ ...config, allowCapture: false }, { pool });
  await assert.rejects(disabled.archiveDay(transfer), { code: "unauthorized" });
  assert.equal(pool.withClient.mock.callCount(), 1);
});

test("only local MCP opts into hybrid archive search", async t => {
  const local = await connect(t,createTbrainServer({searchArchive:echo},{localHybrid:true}));
  const remote = await connect(t,createTbrainServer({searchArchive:echo}));
  const request = {mode:"hybrid",query:"a paraphrase"};
  assert.equal((await local.call("search_archive",request)).mode,"hybrid");
  assert.equal((await local.call("search_archive",{...request,per_episode:12})).per_episode,12);
  await local.call("search_archive",{...request,per_episode:13},true);
  await remote.call("search_archive",{...request,mode:"episodes",per_episode:12},true);
  assert.equal((await local.call("search_archive",{...request,rerank:true})).rerank,true);
  assert.equal((await local.call("search_archive",{...request,wide:true})).wide,true);
  await local.call("search_archive",{query:"x",mode:"episodes",wide:true},true);
  await local.call("search_archive",{...request,wide:true,per_episode:2},true);
  await local.call("search_archive",{query:"x",mode:"episodes",rerank:true},true);
  await remote.call("search_archive",{...request,rerank:true},true);
  await remote.call("search_archive",request,true);
  const passages={...request,mode:"passages"};
  assert.equal((await local.call("search_archive",passages)).mode,"passages");
  assert.equal((await local.call("search_archive",{...passages,brief:true})).mode,"passages");
  await local.call("search_archive",{...request,brief:true},true);
  assert.equal((await local.call("search_archive",{...passages,brief:true,rerank:true})).rerank,true);
  const wider={...passages,brief:true,rerank:true,wide:true};
  assert.equal((await local.call("search_archive",wider)).wide,true);
  await remote.call("search_archive",wider,true);
  for (const extra of [{brief:false},{rerank:false},{per_episode:1},{contextual:true},{deep:true}]) {
    await local.call("search_archive",{...wider,...extra},true);
  }
  await remote.call("search_archive",{...passages,brief:true,rerank:true},true);
  await remote.call("search_archive",{...passages,brief:true},true);
  await remote.call("search_archive",passages,true);
  for (const extra of [{wide:true},{rerank:true},{per_episode:1}]) {
    await local.call("search_archive",{...passages,...extra},true);
  }
  const blend={mode:"blend",query:request.query,rerank:true};
  const contextual={mode:"blend",query:request.query,contextual:true};
  assert.equal((await local.call("search_archive",contextual)).contextual,true);
  assert.equal((await local.call("search_archive",{...contextual,context:12})).context,12);
  assert.equal((await local.call("search_archive",{...contextual,focus:4})).focus,4);
  for (const extra of [{focus:25},{focus:1.5},{role:"user"},{from:"2026-09-24T00:00:00Z"},{context:1},{mode:"episodes",contextual:false}])
    await local.call("search_archive",{...contextual,focus:2,...extra},true);
  await remote.call("search_archive",{...contextual,focus:4},true);
  await local.call("search_archive",{...contextual,context:1,role:"user"},true);
  assert.equal((await local.call("search_archive",{...contextual,rerank:true})).rerank,true);
  assert.equal((await local.call("search_archive",{...blend,deep:true})).deep,true);
  await local.call("search_archive",{...request,deep:true},true);
  await remote.call("search_archive",{...blend,deep:true},true);
  await remote.call("search_archive",contextual,true);
  assert.deepEqual((await local.call("search_archive",blend)).mode,"blend");
  await local.call("search_archive",{...blend,per_episode:3},true);
  await remote.call("search_archive",{...blend,rerank:false},true);
});
