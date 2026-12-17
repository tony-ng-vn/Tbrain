import { z } from "zod";
import { transferSchema } from "./tbrain-transfer.mjs";
import { outcomeReportSchema } from "./operation-feedback.mjs";
import { modelFree } from "./runtime-profile.mjs";
import { archiveSearchShape, localArchiveSearchShape, evidenceReadShape, sourceReadShape } from "./tbrain-store.mjs";

const commands = {
  "index-status": {
    usage: "index-status [--source-id UUID | --receipt-id UUID]",
    note: "Inspect stored and missing search vectors. Choose either one source or one archive receipt, or omit both for evidence and approved nodes. A complete index does not guarantee a useful answer.",
  },
  "trace-status": {
    usage: "trace-status",
    note: "Inspect this process's private operation journal and recording counters. Other processes have their own counters. This command does not need the memory database.",
  },
  trace: {
    usage: "trace ID [--kind operation|report]",
    note: "Read a returned trace identifier. The default kind is operation. Use report for caller feedback. A missing finish means unknown or still running, not a failed save.",
  },
  traces: {
    usage: "traces [--day DATE] [--limit N] [--after ID] [--kind operations|reports] [--workflow-id UUID] [--parent-id ID] [--operation-id ID] [--operation NAME] [--outcome success|error|incomplete] [--min-duration-ms N]",
    note: "List records for a UTC day, default today. The limit defaults to 20 and accepts 1 through 100 inspected records before filtering. Follow next_after even on an empty page. Results use identifier order. Workflow IDs filter both kinds; parent IDs, action names, outcomes, and minimum durations filter operations only. Use the action name in start.operation, such as recall or sync. Incomplete means no finish record. Duration filters need a completed timing and accept nonnegative milliseconds, including fractions. Operation IDs filter reports. Combined filters must all match.",
  },
  "trace-summary": {
    usage: "trace-summary [--day DATE] [--limit N] [--after-operation ID|done --after-report ID|done]",
    note: "Summarize a UTC day, default today. The limit defaults to 1000 and accepts 1 through 1000 records of each kind. Follow next.arguments until next is null. Supply both continuation positions, using done for a null position. Each page has its own counts and timings. Add counts across pages, but do not combine percentiles. exhaustive is true only when one initial page covers the whole day. Timings describe inspected calls, not answer quality.",
  },
  "report-outcome": {
    usage: "report-outcome FILE",
    note: "Read a JSON file of at most 16384 bytes and append unverified caller feedback to the private journal. Supply operation_id or workflow_id, or both. Use expected_node_ids and used_node_ids for approved nodes, and expected_evidence_ids and used_evidence_ids for source passages. Each list accepts at most 20 UUIDs. Do not include source text or private internal reasoning. This does not create an approved memory.",
    schema: outcomeReportSchema,
  },
  validate: {
    usage: "validate FILE",
    note: "Validate a portable transfer JSON file of at most 4 MiB without the database. This never saves. Validation reports field paths without echoing rejected values. It does not establish source permission or prove that a source exists.",
    schema: transferSchema,
  },
  import: {
    usage: "import FILE --authorize",
    note: "Import an explicitly authorized review from a portable transfer JSON file of at most 4 MiB. Configured source permissions and exclusions still apply. Preserve source identity and revision on retries. Verify the returned receipt before reporting a save. This appends unratified evidence, not approved beliefs or connections.",
    schema: transferSchema,
  },
  status: {
    usage: "status",
    note: "Check archive storage availability. This requires the configured memory database. A connection failure is not evidence that memory is empty.",
  },
  receipt: {
    usage: "receipt ID",
    note: "Read a committed archive receipt by its returned UUID. A receipt proves that capture committed. It does not independently verify the source's claims or completeness.",
  },
  verify: {
    usage: "verify ID",
    note: "Verify a committed archive receipt against its stored transfer digest and saved evidence text. Supply the receipt UUID returned by import. This reads existing records and does not save a new capture.",
  },
  export: {
    usage: "export ID",
    note: "Return the complete stored transfer after checking its digest against the receipt. Supply a receipt UUID. The output contains source text; keep exported files in private storage.",
  },
  search: modelFree ? {
    usage: "search QUERY [--mode literal|exact|episodes] [--per-episode N] [--from ISO] [--until ISO] [--source-id UUID] [--episode-id UUID] [--role ROLE] [--offset N] [--limit N]",
    note: "Search without models. Use --episode-id with a previous hit to narrow a follow-up. Use literal for web-search syntax, exact for case-sensitive substrings after trimming or episodes for scattered terms. Only episodes accepts --per-episode (1 to 5). Follow read instructions and next_offset. Missing evidence is unknown.",
    schema: z.object(archiveSearchShape),
  } : {
    usage: "search QUERY [--mode literal|exact|episodes|hybrid|blend|passages] [--per-episode N] [--rerank] [--wide] [--brief] [--contextual] [--deep] [--context N|--focus N] [--from ISO] [--until ISO] [--source-id UUID] [--episode-id UUID] [--role user|assistant|system|tool|other|unknown] [--offset N] [--limit N]",
    note: "Search source evidence with PostgreSQL web-search syntax. Use --episode-id with literal, exact or episodes to search one previous hit's episode. Use --mode exact to match a case-sensitive substring including punctuation after trimming the query. Literal, exact and episodes use no models. Narrow by source or role and follow each read instruction. Ordinary words must all match; use distinctive words or explicit OR alternatives. Use --mode episodes for a natural question and one cited match per episode. Use --mode hybrid to include indexed paraphrases with the local model. In hybrid mode with one citation per episode, --wide admits weaker matches and up to 40 episodes per method. Use --mode blend to rank the same wide candidates by keyword strength and similarity with one citation per episode. This can change the first hit. Only in blend mode, --contextual uses a local model to reorder up to ten conversations, including the first. It scores one neighbor per side. Add --rerank to also score up to two per side at extra cost. Role or date filters restrict scoring to the citation. In blend mode, --deep enables both views and considers up to twenty conversations while keeping their combined first five. In blend mode without role or date filters, --context N returns up to 12 neighboring passages per side with separate citations, capped at 512 characters each. This does not change scoring. Instead of --context, use --focus N (1 to 24) to select neighbors across both sides under one cap per hit. The same filter restrictions apply. Relative positions mark gaps. Use --mode passages to rank individual messages by keyword coverage and similarity without grouping by episode. Only in passages mode, --brief reorders up to ten hits and can shorten the first page. Keep --brief when following next_offset to check for corrections. Omit --per-episode in this mode. Only with --brief in this mode, add --rerank to score up to ten passages with a local model at extra cost for neutral questions naming a visible speaker. Use --brief --rerank --wide to score up to twenty eligible passages. A clear named match can return one citation on the first page. Follow next_offset with the same flags to see the remaining results. Without --contextual in hybrid or blend mode, --rerank scores up to 20 results with a second local model and keeps the first hit. With --wide and no role or date filter, reranking can also score user openings for counts and timelines. For personal counts and timelines it can select 20 from the first 40. For personal questions it can reorder later hits through position 40. With episodes or hybrid, --per-episode N sets a cap of 1 to 12 matching passages per episode within the same result limit (default 1). Dates require known message timestamps. Follow next_offset for more results. An empty result does not prove absence. Schema keys use underscores where command flags use hyphens.",
    schema: z.object(localArchiveSearchShape),
  },
  read: {
    usage: "read ID [OFFSET LIMIT] [--offset N] [--limit N] [--text-offset N] [--text-limit N] [--related-offset N]",
    note: "Read a saved archive by receipt or episode UUID. Message offset defaults to 0, maximum 100000; message limit defaults to 10, maximum 20. Text offset defaults to 0, maximum 200000; text limit defaults to 4000, maximum 8000. Follow next_offset for messages and each next_text_offset for longer text. Pass next_related_offset to --related-offset to continue the revision history in pages of 100. Positional and named page arguments cannot duplicate each other.",
  },
  source: {
    usage: "source ID [OFFSET LIMIT] [--offset N] [--limit N]",
    note: "Read retained source text by receipt or episode UUID. Offset defaults to 0 and accepts nonnegative safe integers; limit defaults to 8000, maximum 12000. Follow next_offset. The origin field distinguishes a supplied source export, rendered messages, and legacy text. Retained text does not prove source completeness.",
    schema: z.object(sourceReadShape),
  },
  evidence: {
    usage: "evidence ID [--context N] [--text-offset N] [--text-limit N]",
    note: "Read an evidence UUID and nearby passages in its saved episode. Context defaults to one neighbor per side and accepts 0 through 3. Follow next_text_offset to continue the matching passage. Neighbors have their own IDs and continuation offsets. Schema keys use underscores where command flags use hyphens.",
    schema: z.object(evidenceReadShape),
  },
};

const helpFlags = new Set(["--help", "-h"]);
export function portableHelp(args) {
  let command;
  if (!args.length) command = undefined;
  else if (args[0] === "help" || helpFlags.has(args[0])) {
    if (args.length > 2) throw Object.assign(new Error("Invalid help request."), { code: "invalid" });
    command = args[1];
  } else if (args.slice(1).some(arg => helpFlags.has(arg))) command = args[0];
  else return null;
  if (command === undefined) return {
    state: "help", commands: Object.values(commands).map(item => item.usage),
    note: "Use COMMAND --help or help COMMAND for arguments and JSON file formats. Validation is offline and never saves. Read and search results include continuation offsets. Import requires explicit authorization.",
  };
  if (!Object.hasOwn(commands, command)) throw Object.assign(new Error("Unknown help command."), { code: "invalid" });
  const entry = commands[command];
  return { state: "help", command, usage: entry.usage, note: entry.note, ...(entry.schema ? { input_schema: z.toJSONSchema(entry.schema, { io: "input" }) } : {}) };
}
