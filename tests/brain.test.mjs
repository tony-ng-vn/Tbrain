import test from "node:test";
import assert from "node:assert/strict";
import { formatIndex, formatShow, formatEvidence, scrubSensitivePatterns } from "../scripts/brain.mjs";

test("the compact index shows dates, IDs, edges, optional recap and local deadlines without body or raw", () => {
  const created_at = "2026-07-02T18:40:33.168Z";
  const first = { id: "11111111-1111-4111-8111-111111111111", type: "event", title: "Founder split",
    raw: "the split happend in june", body: "In June.\n\nIt still stings.", created_at };
  const second = { id: "22222222-2222-4222-8222-222222222222", type: "quote", title: "Redirection", created_at: new Date(created_at) };
  const edge = { source: first.id, target: second.id, src_title: first.title, tgt_title: second.title, why: "It redirected him." };
  const index = formatIndex([first, second], [edge], null);
  for (const text of ["nodes=2", "edges=1", first.id, edge.why]) assert.ok(index.includes(text), text);
  assert.match(index, /2026-07-02\s+event\s+Founder split/);
  assert.match(index, /2026-07-02\s+quote\s+Redirection/);
  assert.match(index, /Founder split\s+->\s+Redirection/);
  assert.doesNotMatch(index, /still stings|happend|LAST TALK/);
  const empty = formatIndex([], [], null);
  assert.match(empty, /nodes=0/);
  assert.match(empty, /edges=0/);
  const recap = { recap: "An open question.", created_at: "2026-07-08T02:00:00.000Z" };
  const due = formatIndex([{ ...first, status: "active", due_at: "2027-08-06T06:59:59.999Z" }], [], recap);
  assert.match(due, /LAST TALK\s+2026-07-08/);
  assert.ok(due.includes(recap.recap));
  assert.match(due, /\[due 2027-08-05\]/);
  const show = formatShow([first]);
  assert.match(show, /READABLE.*RAW/s);
  for (const text of [first.title, first.body, first.raw]) assert.ok(show.includes(text), text);
});

test("evidence displays metadata, quotes, speaker, redaction and sender deletion", () => {
  const episode = { id: "episode", source_locator: "session-abc", occurred_at: "2026-07-10T09:00:00Z", raw: "episode text" };
  const source = { label: "synthetic sessions", kind: "test" };
  const spans = [
    { id: "e1", quote: "hello there", start_offset: 0, end_offset: 11, speaker: "tony" },
    { id: "e2", quote: "general kenobi", start_offset: 12, end_offset: 26, sender_deleted_at: "2026-07-14T00:00:00Z" },
    { id: "e3", quote: "[REDACTED:ssn_pattern]", start_offset: 27, end_offset: 38, redaction_reason: "ssn_pattern" },
  ];
  const out = formatEvidence(episode, source, spans);
  for (const text of [source.label, episode.source_locator, episode.raw, "2026-07-10", "tony", ...spans.map(s => s.quote)]) {
    assert.ok(out.includes(text), text);
  }
  assert.match(out, /deleted/i);
  assert.doesNotMatch(out, /\d{3}-\d{2}-\d{4}/);
  assert.ok(formatEvidence(episode, source, []).includes(episode.source_locator));
});

test("sensitive pattern redaction handles multiple secrets and checks Luhn validity", () => {
  const ssn = "123-45-6789", card = "4111111111111111";
  const trailing = scrubSensitivePatterns("card: " + card + " thanks");
  assert.match(trailing.text, /^card: \[REDACTED:credit_card_pattern\] *thanks$/);
  assert.equal(trailing.redactions[0].reason, "credit_card_pattern");
  const cases = [
    ["ordinary text", "ordinary text", []],
    ["card: 4111111111111112", "card: 4111111111111112", []],
    [`SSN ${ssn} ok`, "SSN [REDACTED:ssn_pattern] ok", ["ssn_pattern"]],
    [`card: ${card}, thanks`, "card: [REDACTED:credit_card_pattern], thanks", ["credit_card_pattern"]],
    [`${ssn} and ${card}`, "[REDACTED:ssn_pattern] and [REDACTED:credit_card_pattern]", ["ssn_pattern", "credit_card_pattern"]],
  ];
  for (const [input, expected, reasons] of cases) {
    const { text, redactions } = scrubSensitivePatterns(input);
    assert.equal(text, expected);
    assert.deepEqual(redactions.map(r => r.reason), reasons);
  }
});
