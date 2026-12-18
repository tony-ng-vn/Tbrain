import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { installLauncher } from "../scripts/lib/agent-launcher.mjs";
import { tempDirectory } from "./helpers/temp-directory.mjs";
import { offline, sandbox } from "./helpers/transport.mjs";

// A fresh process measures the actual module graph, independent of test order.
const guard = (recall = false) => `import { registerHooks } from 'node:module';
  registerHooks({ resolve(id, context, next) {
    if (id === "chrono-node" || id === "onnxruntime-node" || id === "@huggingface/transformers" || (${!recall} && id.endsWith("/recall.mjs"))) {
      throw new Error("unexpected startup dependency " + id);
    }
    return next(id, context);
  }});`;

test("portable and ingest help skip recall, inference and unused date locales", t => {
  const home = tempDirectory(t);
  const { brainRunPath } = installLauncher({ repoRoot: process.cwd(), homeDir: home, nodePath: process.execPath });
  const env = { PATH: process.env.PATH, HOME: home, DATABASE_URL: offline, DATABASE_URL_DEV: offline, BRAIN_SCHEMA: "brain_dev", TBRAIN_TRACE: "0",
    NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(guard()) };
  for (const args of [["tbrain.mjs", "--help"], ["tbrain.mjs", "index-status", "--help"], ["ingest-sessions.mjs", "--help"]]) {
    const result = execFileSync(brainRunPath, args, { env, encoding: "utf8", timeout: 10000, stdio: "pipe" });
    assert.equal(JSON.parse(result).state, "help");
  }
});

test("the launcher supports piped writes and reads without the recall runtime", async t => {
  const { env, portable } = await sandbox(t);
  const home = tempDirectory(t);
  const { brainRunPath } = installLauncher({ repoRoot: process.cwd(), homeDir: home, nodePath: process.execPath });
  env.HOME = home;
  env.NODE_OPTIONS = "--import=data:text/javascript," + encodeURIComponent(guard());
  const invoke = (args, input) => JSON.parse(execFileSync(brainRunPath, ["brain.mjs", ...args, "--json-errors"],
    { env, input: JSON.stringify(input), encoding: "utf8", timeout: 10000, stdio: "pipe" }));
  const raw = "  Remember this goal due August 5 2097.\n";
  const { id, due_at } = invoke(["add-node"], { title: "Goal", raw });
  assert.equal(due_at, "2097-08-06T06:59:59.999Z");
  assert.equal(invoke(["get-node", id]).raw, raw);
  assert.equal(invoke(["get-node", id]).due_at, due_at);
  assert.equal(invoke(["add-node"], { raw: "" }).error.code, "invalid");
  const status=portable(["status"]);
  assert.equal(status.storage, "ready");
  assert.deepEqual(status.exact_search_indexes,{quote_prefix:true,long_quotes:true});
});

test("MCP discovery and exact reads work without the local inference runtime", async t => {
  const { start, cli } = await sandbox(t);
  const node = cli("add-node", {title: "Port", raw: "Exact port"});
  const client = await start("tbrain-mcp", { NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(guard(true)) });
  assert.ok((await client.list()).some(tool => tool.name === "recall"));
  assert.deepEqual((await client.call("status",{})).exact_search_indexes,{quote_prefix:true,long_quotes:true});
  assert.equal((await client.call("get_node", {id:node.id})).raw, "Exact port");
});

test("model-free CLI and MCP find an identifier, inspect context and refine by speaker",async t=>{
  const {start,cli,env,portable}=await sandbox(t);
  const source_id=cli("add-source",{kind:"synthetic",label:"model-free"}).id;
  env.TBRAIN_ALLOWED_SOURCE_IDS=source_id;
  env.NODE_OPTIONS="--import=data:text/javascript,"+encodeURIComponent(guard(true));
  const client=await start("tbrain-mcp",{TBRAIN_ALLOW_CAPTURE:"1"});
  const query="A++ OR C# %_";
  const {transfer}=await client.call("prepare_capture",{
    source_key:"identifier",platform:"test",revision:"1",
    messages:[{role:"user",text:"Reference "+query},{role:"assistant",text:"See ticket-42."}],
  });
  const receipt=cli("import-transfer",transfer,"--authorize");
  const hit=portable(["search",query,"--mode","exact"]).hits[0];
  assert.equal(hit.id,receipt.evidence_ids[0]);
  const {trace:browseTrace,...turns}=await client.call("search_archive",{mode:"browse",episode_id:hit.episode_id,role:"assistant"});
  assert.equal(browseTrace.disabled,true);
  assert.deepEqual(turns.hits.map(h=>h.id),[receipt.evidence_ids[1]]);
  assert.deepEqual(turns,portable(["search","--mode","browse","--episode-id",hit.episode_id,"--role","assistant"]));
  const leads=[hit.episode_id,hit.episode_id.toUpperCase()];
  const {trace:listTrace,...listed}=await client.call("search_archive",{mode:"browse",episode_ids:leads});
  assert.equal(listTrace.disabled,true);
  assert.deepEqual(listed.hits.map(h=>h.id),receipt.evidence_ids);
  assert.deepEqual(listed,portable(["search","--mode","browse","--episode-ids",leads.join(",")]));
  const {after}=await client.call("read_evidence",{...hit.read.arguments,context:1});
  assert.equal(after[0].text,"See ticket-42.");
  const plan={searches:[{query,mode:"exact"},{query:"ticket-42",mode:"messages"}]};
  const {trace:scanTrace,...scan}=await client.call("explore_archive",plan);
  assert.equal(scanTrace.disabled,true);
  const fromCli=JSON.parse(execFileSync(process.execPath,["scripts/tbrain.mjs","explore","-"],
    {env,input:JSON.stringify(plan),encoding:"utf8",timeout:10000}));
  assert.deepEqual(fromCli,scan);
  const request={...plan,view:"cited",context:1,hit_budget:2};
  const {trace:citedTrace,...cited}=await client.call("explore_archive",request);
  assert.equal(citedTrace.disabled,true);
  assert.deepEqual(cited.pages.map(page=>page.matches.length),[1,1]);
  assert.deepEqual(JSON.parse(execFileSync(process.execPath,["scripts/tbrain.mjs","explore","-"],
    {env,input:JSON.stringify(request),encoding:"utf8",timeout:10000})),cited);
  assert.equal(cited.passages[cited.pages[0].matches[0]].id,hit.id);
  assert.equal(cited.passages[cited.pages[1].matches[0]].text,"See ticket-42.");
  const reads=scan.pages.map(p=>({id:scan.passages[p.matches[0]].id}));
  assert.deepEqual(reads.map(r=>r.id),receipt.evidence_ids);
  const verified=await client.call("explore_archive",{reads,context:1});
  assert.deepEqual(verified.reads[0].after,after);
  assert.equal(verified.reads[1].evidence.text,"See ticket-42.");
  const question="Which ticket should I see for this reference?";
  const empty=await client.call("search_archive",{query:question});
  assert.equal(empty.state,"no_matches");
  assert.deepEqual(empty.hits,[]);
  assert.match(empty.coverage,/episodes.*per_episode/);
  const {trace:hintTrace,...expanded}=await client.call("search_archive",{query:"unmatched",mode:"messages",hints:"ticket"});
  assert.equal(hintTrace.disabled,true);
  assert.ok(expanded.hits.some(h=>h.id===receipt.evidence_ids[1]));
  assert.deepEqual(expanded,portable(["search","unmatched","--mode","messages","--hints","ticket"]));
  const {trace:filterTrace,...filtered}=await client.call("search_archive",{query:question,mode:"messages",keyword_filter:"ticket"});
  assert.equal(filterTrace.disabled,true);
  assert.ok(filtered.hits.some(h=>h.id===receipt.evidence_ids[1]));
  assert.deepEqual(filtered,portable(["search",question,"--mode","messages","--keyword-filter","ticket"]));
  const messages=portable(["search",question,"--mode","messages"]);
  assert.ok(messages.hits.some(h=>h.id===receipt.evidence_ids[1]));
  const retry=await client.call("search_archive",{query:question,mode:"episodes",per_episode:5});
  assert.ok(retry.hits.some(h=>h.id===receipt.evidence_ids[1]));
  const {trace,...compact}=await client.call("search_archive",{query,mode:"exact",view:"compact",context:1});
  assert.equal(trace.disabled,true);
  assert.deepEqual(compact,portable(["search",query,"--mode","exact","--view","compact","--context","1"]));
  const {trace:budgetTrace,...budget}=await client.call("search_archive",{query,mode:"exact",view:"compact",context:1,context_limit:1});
  assert.equal(budgetTrace.disabled,true);
  assert.deepEqual(budget,portable(["search",query,"--mode","exact","--view","compact","--context","1","--context-limit","1"]));
  assert.equal(budget.hits[0].after[0].relative_position,1);
  const {trace:remainingTrace,...remaining}=await client.call("search_archive",
    {query,mode:"exact",view:"compact",context:1,context_limit:"remaining",limit:2});
  assert.equal(remainingTrace.disabled,true);
  assert.deepEqual(remaining,budget);
  assert.deepEqual(remaining,portable(["search",query,"--mode","exact","--view","compact",
    "--context","1","--context-limit","remaining","--limit","2"]));
  const [neighbor]=compact.hits[0].after;
  assert.equal(neighbor.id,after[0].id);
  assert.equal((await client.call("read_evidence",{id:neighbor.id})).evidence.text,"See ticket-42.");
  const skip=[hit.episode_id,"00000000-0000-0000-0000-000000000000"];
  const {trace:skipTrace,...skipped}=await client.call("search_archive",{query,mode:"exact",exclude_episode_ids:skip});
  assert.equal(skipTrace.disabled,true);
  assert.deepEqual(skipped.hits,[]);
  assert.deepEqual(skipped,portable(["search",query,"--mode","exact","--exclude-episode-ids",skip.join(",")]));
  const skippedIds=[hit.id,neighbor.id];
  const {trace:omitTrace,...omitted}=await client.call("search_archive",{query,mode:"exact",exclude_evidence_ids:skippedIds});
  assert.equal(omitTrace.disabled,true);
  assert.ok(omitted.hits.every(h=>!skippedIds.includes(h.id)));
  assert.deepEqual(omitted,portable(["search",query,"--mode","exact","--exclude-evidence-ids",skippedIds.join(",")]));
  const {trace:selectionTrace,...selected}=await client.call("search_archive",{query,mode:"exact",episode_ids:skip});
  assert.equal(selectionTrace.disabled,true);
  assert.ok(selected.hits.some(h=>h.id===hit.id));
  assert.deepEqual(selected,portable(["search",query,"--mode","exact","--episode-ids",skip.join(",")]));
  const refined={query:"ticket-42",source_id:hit.source.id,episode_id:hit.episode_id,role:"assistant"};
  assert.deepEqual(portable(["search",refined.query,"--episode-id",hit.episode_id]).hits.map(r=>r.id),[receipt.evidence_ids[1]]);
  assert.deepEqual(portable(["search",refined.query,"--episode-id","00000000-0000-0000-0000-000000000000"]).hits,[]);
  for (const mode of ["exact","literal","episodes","messages"]) {
    const page=await client.call("search_archive",{...refined,mode});
    assert.deepEqual(page.hits.map(r=>r.id),[receipt.evidence_ids[1]]);
  }
});
