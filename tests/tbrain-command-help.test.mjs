import test from "node:test";
import { portableHelp } from "../scripts/lib/tbrain-help.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const unavailable = "postgresql://127.0.0.1:1/unavailable";
function cli(...args) {
  return run(process.execPath, ["scripts/tbrain.mjs", ...args], {
    encoding: "utf8", timeout: 10000,
    env: { ...process.env, BRAIN_SCHEMA: "brain_dev", TBRAIN_TRACE: "0", DATABASE_URL: unavailable, DATABASE_URL_DEV: unavailable },
  });
}

test("every portable command explains its use without storage or input files", async t => {
  const general = JSON.parse((await cli("--help")).stdout);
  assert.equal(general.state, "help");
  assert.ok(general.commands.some(usage => usage.startsWith("evidence ")));
  for (const usage of general.commands) {
    const command = usage.split(" ")[0];
    await t.test(command, () => {
      const help = portableHelp([command, "--help"]);
      assert.deepEqual(portableHelp(["help", command]), help);
      assert.equal(help.state, "help");
      assert.equal(help.command, command);
      assert.equal(help.usage, usage);
      assert.ok(help.note.length > 20);
    });
  }
});

test("file commands expose the actual JSON format without reading a supplied file", async () => {
  await Promise.all(["validate", "import", "report-outcome"].map(async command => {
    const result = await cli(command, "/PRIVATE_MISSING_FILE", "--help");
    const help = JSON.parse(result.stdout);
    assert.equal(help.input_schema.type, "object");
    assert.ok(help.input_schema.properties);
    assert.doesNotMatch(result.stdout, /PRIVATE_MISSING_FILE/);
    assert.equal(result.stderr, "");
  }));
  const report = JSON.parse((await cli("report-outcome", "--help")).stdout);
  assert.ok(report.input_schema.properties.finding.enum.includes("incomplete_readback"));
  assert.match(report.note, /operation_id.*workflow_id/);
  assert.deepEqual(report.input_schema.required, ["stage", "outcome", "finding"]);
  const evidence = JSON.parse((await cli("help", "evidence")).stdout);
  assert.deepEqual(evidence.input_schema.required, ["id"]);
  assert.equal(evidence.input_schema.properties.text_offset.maximum, Number.MAX_SAFE_INTEGER);
});

test("invalid commands and options point to offline help without echoing input", async () => {
  const invalid = [
    ["PRIVATE_UNKNOWN"], ["PRIVATE_UNKNOWN", "--help"], ["help", "PRIVATE_UNKNOWN"],
    ["search", "PRIVATE_QUERY", "--limit", "0"], ["search", "PRIVATE_QUERY", "--invented", "PRIVATE_VALUE"],
  ];
  await Promise.all(invalid.map(args => assert.rejects(cli(...args), error => {
    assert.equal(error.code, 1);
    const failure = JSON.parse(error.stderr);
    assert.equal(failure.error.code, "invalid");
    assert.match(failure.error.help, /--help/);
    assert.doesNotMatch(error.stdout + error.stderr, /PRIVATE|unavailable|ECONNREFUSED/);
    return true;
  })));
});

test("search help explains how to continue a single wide passage result",()=>{
  const {note}=portableHelp(["search","--help"]);
  assert.match(note,/--brief --rerank --wide/);
  assert.match(note,/one citation.*next_offset/);
  assert.doesNotMatch(note,/Omit --per-episode and --wide/);
});
