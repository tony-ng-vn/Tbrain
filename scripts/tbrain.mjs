// Portable file entry point. All capture writes still pass through brain.mjs.
import { runTracedCli, recordTraceInput } from "./lib/operation-cli.mjs";
import { operationContext } from "./lib/operation-context.mjs";
import { readFileSync, statSync } from "node:fs";
import { inspectTransfer, MAX_TRANSFER_BYTES, digest } from "./lib/tbrain-transfer.mjs";
import { z } from "zod";
import { loadEnvLocal, makeClient, schemaTables, importArchive } from "./brain.mjs";
import { archiveSearchShape, archiveError, errorCode, readArchive, readReceipt, readSource, searchArchive, archiveStatus, readEvidence, evidenceReadShape, archiveSearchOptions, sourceReadShape, archiveReadShape } from "./lib/tbrain-store.mjs";
import { exploreArchive, parseExploration } from "./lib/archive-explore.mjs";
import { portableHelp } from "./lib/tbrain-help.mjs";

function parseArgs(args) {
  // Only browse takes flag pairs without a positional search query.
  // Preserve literal queries starting with dashes when a value is present.
  const flagsOnly=args[0]==="search" && args[1]?.startsWith("--") && args.length%2===1;
  const [command, value, ...rest] = flagsOnly ? ["search",undefined,...args.slice(1)] : args;
  if (command === "explore" && value && !rest.length) return { command, value };
  if (command === "index-status") return { command, options: index.parseIndexArgs(args.slice(1)) };
  const commands = new Set(["validate", "import", "status", "receipt", "verify", "export", "search", "read", "source", "evidence"]);
  if (!commands.has(command) || (command !== "status" && !value && !flagsOnly) || (command === "status" && value !== undefined)) throw archiveError("invalid");
  const flagNames = {
    search: ["mode", "hints", "keyword-filter", "view", "per-episode", "context-limit", "context", "focus", "from", "until", "source-id", "episode-id", "episode-ids", "exclude-episode-ids", "role", "offset", "limit"],
    read: ["offset", "limit", "text-offset", "text-limit", "related-offset"], source: ["offset", "limit"],
    evidence: ["context", "text-offset", "text-limit"], import: ["authorize"],
  };
  const options = {};
  let position = 0;
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith("--")) {
      if (!["read", "source"].includes(command) || position > 1) throw archiveError("invalid");
      const key = ["offset", "limit"][position++];
      if (key in options) throw archiveError("invalid");
      options[key] = Number(token);
      continue;
    }
    const name = token.slice(2), key = name.replaceAll("-", "_");
    if (!(flagNames[command] ?? []).includes(name) || key in options) throw archiveError("invalid");
    if (name === "authorize") { options[key] = true; continue; }
    const input = rest[++i];
    if (input === undefined || input.startsWith("--")) throw archiveError("invalid");
    if (key === "episode_ids" || key === "exclude_episode_ids") { options[key] = input.split(","); continue; }
    if (key === "context_limit" && input === "remaining") { options[key] = input; continue; }
    options[key] = ["per_episode", "context_limit", "offset", "limit", "context", "focus", "text_offset", "text_limit", "related_offset"].includes(key) ? Number(input) : input;
  }
  if (command === "search") {
    const shape=z.strictObject(archiveSearchShape);
    archiveSearchOptions(shape.parse({ query: value, ...options }));
  }
  if (command === "evidence") z.object(evidenceReadShape).parse({ id: value, ...options });
  if (["read", "source", "receipt", "verify", "export"].includes(command)) z.uuid().parse(value);
  if (command === "source") z.object(sourceReadShape).parse({ id: value, ...options });
  if (command === "read") z.object(archiveReadShape).parse({ id: value, ...options });
  return { command, value, options };
}

async function traceCommand(args, journal) {
  const [command, ...rest] = args;
  const options = {};
  let value;
  const allowed = command === "trace" ? ["kind"] : command === "traces" ? ["day", "limit", "after", "kind", "workflow-id", "parent-id", "operation-id", "operation", "outcome", "min-duration-ms"] : command === "trace-summary" ? ["day", "limit", "after-operation", "after-report"] : [];
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith("--")) {
      if (!["trace", "report-outcome"].includes(command) || value !== undefined) throw archiveError("invalid");
      value = rest[i];
    } else {
      const flag = rest[i].slice(2), key = flag.replaceAll("-", "_"), item = rest[++i];
      if (!allowed.includes(flag) || key in options || item === undefined || item.startsWith("--")) throw archiveError("invalid");
      options[key] = ["limit", "min_duration_ms"].includes(key) ? Number(item) : item;
    }
  }
  if (command === "trace-status") return journal.status();
  if (command === "trace-summary") {
    for (const key of ["after_operation", "after_report"]) if (options[key] === "done") options[key] = null;
    return journal.summary(options);
  }
  if (command === "traces") {
    const { kind = "operations", ...page } = options;
    if (!["operations", "reports"].includes(kind)) throw archiveError("invalid");
    return kind === "reports" ? journal.listReports(page) : journal.list(page);
  }
  if (!value) throw archiveError("invalid");
  if (command === "trace") {
    if (![undefined, "operation", "report"].includes(options.kind)) throw archiveError("invalid");
    return options.kind === "report" ? journal.readReport(value) : journal.read(value);
  }
  let report;
  try {
    if (statSync(value).size > 16384) throw archiveError("invalid");
    report = JSON.parse(readFileSync(value, "utf8"));
  } catch { throw archiveError("invalid"); }
  await recordTraceInput(report);
  return journal.report(report);
}

// Preserve the controlled import-transfer operation and its child trace without
// starting another Node process. Never retry a failed or uncertain commit here.
async function importFile(input, authorize) {
  return runTracedCli("brain_cli", "import-transfer", ["import-transfer", "--authorize", "--json-errors"], async () => {
    await recordTraceInput(input);
    const schema = process.env.BRAIN_SCHEMA || "public";
    schemaTables(schema);
    const client = makeClient();
    // Retain the former subprocess deadline even on a stalled connection.
    let closing;
    const deadline = setTimeout(() => { closing = client.end().catch(() => {}); }, 180000).unref();
    try {
      await client.connect();
      return await importArchive(client, schema, input, {
        allowCapture: authorize === true,
        allowedSourceIds: (process.env.TBRAIN_ALLOWED_SOURCE_IDS || "").split(",").map(id => id.trim()).filter(Boolean),
      });
    } finally {
      clearTimeout(deadline);
      await (closing ?? client.end());
    }
  });
}

async function explorationInput(file) {
  const max=128*1024;
  try {
    if (file!=="-") {
      const info=statSync(file);
      if (!info.isFile() || info.size>max) throw archiveError("invalid");
      return parseExploration(JSON.parse(readFileSync(file,"utf8")));
    }
    const chunks=[];
    let bytes=0;
    for await (const chunk of process.stdin) {
      bytes+=chunk.length;
      if (bytes>max) throw archiveError("invalid");
      chunks.push(chunk);
    }
    return parseExploration(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch { throw archiveError("invalid"); }
}

async function main() {
  const help = portableHelp(process.argv.slice(2));
  if (help) return help;
  if (["trace-status", "trace", "traces", "trace-summary", "report-outcome"].includes(process.argv[2])) {
    return traceCommand(process.argv.slice(2), operationContext.getStore().journal);
  }
  const { command, value, options } = parseArgs(process.argv.slice(2));
  const exploration=command==="explore" ? await explorationInput(value) : null;
  if (["validate", "import"].includes(command)) {
    let input;
    try {
      if (statSync(value).size > MAX_TRANSFER_BYTES) throw new Error();
      input = JSON.parse(readFileSync(value, "utf8"));
    } catch { throw archiveError("invalid"); }
    await recordTraceInput(input);
    const prepared = inspectTransfer(input);
    if (!prepared.valid) {
      const error = archiveError("invalid");
      error.validation = prepared;
      throw error;
    }
    if (command === "validate") return prepared;
    if (!options.authorize) throw archiveError("unauthorized");
    return importFile(input, options.authorize);
  }
  const schema=process.env.BRAIN_SCHEMA||"public";
  schemaTables(schema);
  const client=makeClient();
  await client.connect();
  try {
    if(command==="status") return await archiveStatus(client,schema);
    if(command==="index-status") return await index.indexStatus(client,schema,options);
    if(command==="read") return await readArchive(client,schema,{id:value,...options});
    if(command==="receipt") return await readReceipt(client,schema,value);
    if(command==="source") return await readSource(client,schema,{id:value,...options});
    if(command==="evidence") return await readEvidence(client,schema,{id:value,...options});
    if(exploration) return await exploreArchive(client,schema,exploration);
    if(command==="search") return await searchArchive(client,schema,{query:value,...options},{exclusive:true});
    if(command==="export" || command==="verify") {
      const receipt=await readReceipt(client,schema,value);
      const row=(await client.query(`select bundle from "${schema}".archive_records where id=$1`,[value])).rows[0];
      if(digest(row.bundle)!==receipt.stored_digest) throw archiveError("conflict");
      if(command==="export") return row.bundle;
      const source=await readArchive(client,schema,{id:value,limit:1});
      const evidence=await client.query(`select quote from "${schema}".evidence where id=any($1::uuid[]) order by start_offset`,[receipt.evidence_ids]);
      if(evidence.rows.length!==row.bundle.messages.length || evidence.rows.some((r,i)=>r.quote!==row.bundle.messages[i].text)) throw archiveError("conflict");
      return {state:"verified",receipt,source:{id:source.id,coverage:source.coverage,total_messages:source.total_messages}};
    }
    throw archiveError("invalid");
  } finally {await client.end();}
}

const args = process.argv.slice(2);
const operation = !args.length || args[0] === "help" || args.some(arg => ["--help", "-h"].includes(arg)) ? "help" : args[0];
const index = operation === "index-status" ? await import("./lib/index-status.mjs") : null;
loadEnvLocal();
runTracedCli("tbrain_cli", operation, args, main).then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{
  const code = errorCode(error);
  console.error(JSON.stringify({state:"failed",saved:false,...(error.validation??{}),error:{code,
    ...(code === "invalid" ? { help: "Run node scripts/tbrain.mjs --help, then COMMAND --help for its arguments and JSON format." } : {}),
  }}));process.exitCode=1;
});
