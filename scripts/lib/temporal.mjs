// The root parse() delegates to this same English casual parser.
import * as chrono from "chrono-node/en";

export const DEFAULT_TIMEZONE = "America/Los_Angeles";

const DEADLINE_CUE = /\b(?:by|deadline|due|expires?|expiration|through|until|lasts?\s+for)\b/i;
const BEFORE_DATE = new RegExp(
  DEADLINE_CUE.source + String.raw`(?:\s+(?:date|is|on|at|the|end of|close of business|no later than|by)){0,5}\s*[:=-]?\s*$`,
  "i",
);
const AFTER_DATE = /^\s*(?:is\s+(?:the\s+)?|[-:]\s*)?(?:deadline|due date|expiration date)\b/i;

export function normalizeTimestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    throw new Error("timestamp must be an ISO 8601 instant with a timezone");
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("timestamp must be a valid ISO 8601 instant");
  return date.toISOString();
}

function resultScore(result, source, referenceDate) {
  // A year or future date can rank deadlines, but cannot establish one.
  // Require the cue to introduce this date or label it directly afterwards.
  const end = result.index + result.text.length;
  const before = source.slice(Math.max(0, result.index - 80), result.index);
  const after = source.slice(end, end + 40);
  let score;
  if (BEFORE_DATE.test(before)) score = 8;
  else if (AFTER_DATE.test(after)) score = 4;
  else return 0;
  if (result.start.isCertain("year")) score += 2;
  if (result.start.date().getTime() >= referenceDate.getTime()) score += 1;
  return score;
}

function endOfDayWhenTimeIsImplied(result) {
  if (result.start.isCertain("hour")) return result.start.date();
  result.start.assign("hour", 23);
  result.start.assign("minute", 59);
  result.start.assign("second", 59);
  result.start.assign("millisecond", 999);
  return result.start.date();
}

export function inferDeadline({
  title = "",
  text = "",
  referenceDate = new Date(),
  timezone = DEFAULT_TIMEZONE,
}) {
  const source = [title, text].filter(Boolean).join("\n");
  const hasDeadlineCue = DEADLINE_CUE.test(source);
  if (!hasDeadlineCue) return null;

  // Chrono accepts numeric minute offsets. IANA names otherwise silently use
  // the host timezone. Resolve the reference and the actual deadline separately.
  const zone = new Intl.DateTimeFormat("en", { timeZone: timezone, timeZoneName: "longOffset" });
  function offset(at) {
    const name = zone.formatToParts(at).find(p => p.type === "timeZoneName").value;
    if (name === "GMT") return 0;
    const [hours, minutes] = name.slice(4).split(":").map(Number);
    return (hours * 60 + minutes) * (name[3] === "-" ? -1 : 1);
  }
  const results = chrono.parse(source, { instant: referenceDate, timezone: offset(referenceDate) }, { forwardDate: false });
  if (results.length === 0) return null;
  const ranked = results
    .map((result) => ({ result, score: resultScore(result, source, referenceDate) }))
    .sort((a, b) => b.score - a.score || b.result.index - a.result.index);
  if (ranked[0].score <= 0) return null;

  const best = ranked[0].result;
  const implied = !best.start.isCertain("timezoneOffset");
  let dueAt = endOfDayWhenTimeIsImplied(best);
  if (implied) {
    best.start.assign("timezoneOffset", offset(dueAt));
    dueAt = best.start.date();
  }
  if (dueAt.getTime() < referenceDate.getTime()) return null;
  return {
    dueAt: dueAt.toISOString(),
    matchedText: best.text,
    origin: "derived",
  };
}

function dateFormatter(timezone) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

// Most summaries have many dates in one time zone. Keep one lazy formatter.
let defaultFormatter;
export function formatLocalDate(value, timezone = DEFAULT_TIMEZONE) {
  const formatter = timezone === DEFAULT_TIMEZONE
    ? (defaultFormatter ??= dateFormatter(timezone))
    : dateFormatter(timezone);
  const parts = formatter.formatToParts(new Date(value));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function reminderLine(row) {
  const date = row.due_at
    ? `${formatLocalDate(row.due_at)} ${DEFAULT_TIMEZONE} (${new Date(row.due_at).toISOString()})`
    : "unscheduled";
  const origin = row.temporal_origin ? `, ${row.temporal_origin}` : "";
  return `- ${date}  ${row.title}  (${row.type || "untyped"}${origin})\n  ${row.node_id}`;
}

export function formatReminderSummary(rows, at = new Date()) {
  const active = rows.filter((row) => (row.status ?? "active") === "active" && row.due_at);
  const overdue = active.filter((row) => row.due_at && new Date(row.due_at) < at);
  const upcoming = active.filter((row) => new Date(row.due_at) >= at);
  const lines = [`REMINDERS  ${at.toISOString()}`, ""];
  lines.push(`OVERDUE (${overdue.length})`);
  lines.push(...(overdue.length > 0 ? overdue.map(reminderLine) : ["(none)"]));
  lines.push("", `UPCOMING (${upcoming.length})`);
  lines.push(...(upcoming.length > 0 ? upcoming.map(reminderLine) : ["(none)"]));
  return lines.join("\n");
}
