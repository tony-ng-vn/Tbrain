import test from "node:test";
import assert from "node:assert/strict";
import { formatReminderSummary, formatLocalDate, inferDeadline, normalizeTimestamp } from "../scripts/lib/temporal.mjs";

const due = "2027-08-06T06:59:59.999Z";
const offer = "Stripe Atlas offer";
function infer(type, title, text, day = "06") {
  return inferDeadline({ type, title, text, referenceDate: new Date(`2026-08-${day}T12:00:00-07:00`) });
}

test("explicit future and same-day deadlines last through local end of day", () => {
  const result = infer("startup", offer, "Right now it is Aug 6 so lets say i have this until Aug 5 2027 to get it");
  assert.equal(result.matchedText, "Aug 5 2027");
  assert.equal(result.dueAt, due);
  assert.equal(result.origin, "derived");
  assert.equal(infer("goal", "Submit today", "Submit this by Aug 6 2026.").dueAt, "2026-08-07T06:59:59.999Z");
  assert.equal(formatLocalDate(due), "2027-08-05");
  assert.equal(formatLocalDate(due, "UTC"), "2027-08-06");
  assert.equal(formatLocalDate(due), "2027-08-05");
  assert.equal(normalizeTimestamp(due), due);
  assert.throws(() => normalizeTimestamp("next summer"), /ISO 8601/i);
});

test("historical dates, past deadlines and goal labels alone do not create reminders", () => {
  for (const input of [
    ["note", "Yosemite memory", "We came back from Yosemite on July 4, 2026."],
    ["goal", "Finished accelerator application", "I submitted it on July 4, 2026."],
    ["goal", "Write about today", "I wrote this goal today Aug 6 2026.", "05"],
    ["note", "Old launch", "The application was due July 4 2025."],
  ]) assert.equal(infer(...input), null, input[1]);
});

test("reminder summary groups active nodes by due date and omits completed nodes", () => {
  const goal = { type: "goal", due_at: "2026-08-05T06:00:00.000Z", temporal_origin: "explicit" };
  const out = formatReminderSummary([
    { ...goal, node_id: "a", title: "Past goal", status: "active" },
    { node_id: "b", type: "startup", title: offer, status: "active", due_at: due, temporal_origin: "derived" },
    { ...goal, node_id: "c", title: "Finished goal", status: "completed" },
  ], new Date("2026-08-06T12:00:00.000Z"));
  for (const phrase of ["OVERDUE", "Past goal", "UPCOMING", offer, "2027-08-05 America/Los_Angeles"]) assert.ok(out.includes(phrase), phrase);
  assert.doesNotMatch(out, /Finished goal/);
});

test("inferred dates use the deadline's offset even when the server or season differs", () => {
  const referenceDate = new Date("2026-01-12T12:00:00Z");
  const deadline = text => inferDeadline({ text, referenceDate })?.dueAt;
  assert.equal(deadline("Due March 14 2027"), "2027-03-15T06:59:59.999Z");
  assert.equal(deadline("Due November 7 2027"), "2027-11-08T07:59:59.999Z");
  assert.equal(deadline("Due August 5 2027 at 3pm UTC"), "2027-08-05T15:00:00.000Z");
});

test("deadline cues must describe the date they select", () => {
  const title = "Apple Arcade repair (December 25, 2026).";
  const referenceDate = new Date("2026-12-26T01:09:38.264Z");
  const detect = text => inferDeadline({ title, text, referenceDate });
  assert.equal(detect(title + "\nNo saves were modified by the repair."), null);
  assert.equal(detect("Reviewed by Tony on December 25, 2026."), null);
  assert.equal(detect("December 25, 2026. Fixed by restarting."), null);
  assert.equal(detect("Due to an outage on December 25, 2026."), null);
  assert.equal(detect("Submit by tomorrow. Reference: January 8, 2027.").matchedText, "tomorrow");
  assert.equal(detect("The deadline is January 8, 2027.").matchedText, "January 8, 2027");
  assert.equal(detect("January 8, 2027 is the deadline.").matchedText, "January 8, 2027");
});
