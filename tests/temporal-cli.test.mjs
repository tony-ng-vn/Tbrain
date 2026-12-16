import test from "node:test";
import assert from "node:assert/strict";
import { loadEnvLocal } from "./helpers/local-env.mjs";
import { sandbox } from "./helpers/transport.mjs";

loadEnvLocal();

test("deadline edits and completion append history without rewriting the node", async t => {
  const { cli, sql } = await sandbox(t);
  const raw = "finish synthetic goal by Aug 5 2027", due_at = "2027-08-06T06:59:59.999Z";
  const { id } = cli("add-node", { type: "goal", title: "Synthetic", raw, body: raw });
  const upcoming = () => cli("list-reminders", undefined, "--at=2026-08-06T23:30:00Z").upcoming.map(row => row.node_id);
  assert.deepEqual(upcoming(), [id]);
  cli("clear-deadline", { raw: "clear that deadline please" }, id);
  assert.deepEqual(upcoming(), []);
  cli("set-deadline", { due_at, raw: "set the deadline back to Aug 5 2027", origin: "explicit" }, id);
  const result = cli("mark-complete", { node_ids: [id], raw: "i finished it please mark it.", occurred_at: "2026-08-06T23:08:16Z" });
  assert.deepEqual(result.completed.map(item => item.id), [id]);
  const [stored] = await sql(`select n.raw, n.body, ts.status, ts.due_at
    from brain_dev.nodes n join brain_dev.node_temporal_state ts on ts.node_id=n.id where n.id=$1`, id);
  assert.deepEqual(stored, { raw, body: raw, status: "completed", due_at: new Date(due_at) });
  const events = await sql("select event_type from brain_dev.node_temporal_events where node_id=$1 order by created_at", id);
  assert.deepEqual(events.map(row => row.event_type), ["deadline_set", "deadline_cleared", "deadline_set", "completed"]);
  assert.deepEqual(upcoming(), []);
});
