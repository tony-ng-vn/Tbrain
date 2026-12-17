import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tempDirectory } from "./helpers/temp-directory.mjs";
import { join } from "node:path";
import { resolveNodePath, installLauncher, launcherPaths } from "../scripts/lib/agent-launcher.mjs";
import { replaceTomlTable, mergeMcpServer, tomlTableExists } from "../scripts/lib/mcp-config.mjs";
import { parseArgs, runInstall } from "../scripts/install-agents.mjs";
import {
  checkSourceReady, needsDependencyInstall, readSourceState, resolveLaunchRoot, runtimePaths, syncRuntime, SourceNotReadyError,
} from "../scripts/lib/agent-runtime.mjs";

const root = "/repo/checkout", node = "/opt/homebrew/bin/node";
const read = path => readFileSync(path, "utf8");
const mkdir = path => mkdirSync(path, { recursive: true });
const servers = ["tbrain"];

// All writes go to a temporary home. Stub the runtime sync and every external command.
async function install(homeDir, options = {}) {
  const lines = [];
  const results = await runInstall({
    repoRoot: root, homeDir, hasCli: () => false, log: line => lines.push(line),
    syncRuntime: ({ dryRun }) => ({
      ...runtimePaths(homeDir), dryRun, action: "update", commit: "abc1234", subject: "a commit on main",
      dependencies: { install: false, reason: "unchanged" }, warnings: ["3 untracked file(s) in this checkout"],
    }),
    ...options,
  });
  return { lines, byId: Object.fromEntries(results.map(row => [row.id, row])) };
}

// A scripted git that answers the read-only questions readSourceState asks
// and records every command, so a test can assert what was and was not run.
function fakeGit({ dirty = [], untracked = [], hasMain = true, hasRemoteMain = true, ahead = 0, behind = 0, described = "abc1234\tland the thing" } = {}) {
  const calls = [];
  const git = (args, cwd) => {
    calls.push({ args, cwd });
    const joined = args.join(" ");
    if (joined.includes("refs/heads/main")) {
      if (!hasMain) throw new Error("no such ref");
      return "aaaaaaa\n";
    }
    if (joined.includes("refs/remotes/origin/main")) {
      if (!hasRemoteMain) throw new Error("no such ref");
      return "bbbbbbb\n";
    }
    if (args[0] === "status") return `${dirty.join("\n")}\n`;
    if (args[0] === "ls-files") return `${untracked.join("\n")}\n`;
    if (args[0] === "rev-list") return `${ahead}\t${behind}\n`;
    if (args[0] === "log") return `${described}\n`;
    // Real git creates the destination; the copy step after it depends on that.
    if (args[0] === "clone") mkdirSync(args[args.length - 1], { recursive: true });
    return "";
  };
  return { git, calls };
}

// A fixture shaped like the real ~/.codex/config.toml: an http_headers
// subtable carrying a live-looking token, an existing fuzzy-brain table
// to replace, and a trailing table with its own env subtable.
const CODEX_FIXTURE = `[mcp_servers.Neon]
url = "https://mcp.neon.tech/mcp"
enabled = false

[mcp_servers.Neon.http_headers]
Authorization = "Bearer napi_FAKETOKEN12345"

[mcp_servers.openaiDeveloperDocs]
url = "https://developers.openai.com/mcp"

[mcp_servers.fuzzy-brain]
command = "/old/worktree/bin/brain-run"
args = ["fuzzy-brain-mcp.mjs"]

[mcp_servers.node_repl]
args = []
command = "/some/node_repl"

[mcp_servers.node_repl.env]
FOO = "bar"
`;

test("stable Node paths take precedence with an executable fallback", () => {
  const resolve = (candidates, usable) => resolveNodePath({ candidates, isExecutable: path => usable.includes(path) });
  const cellar = "/opt/homebrew/Cellar/node/26.6.0/bin/node";
  assert.equal(resolve([node, cellar], [node, cellar]), node);
  assert.equal(resolve([undefined, node, "/it/self"], ["/it/self"]), "/it/self");
});

test("TOML replacement and append are idempotent and preserve every unrelated byte", () => {
  const table = "mcp_servers.fuzzy-brain";
  const body = `[${table}]\ncommand = "/x/brain-run"\nargs = ["fuzzy-brain-mcp.mjs"]`;
  const unrelated = '[mcp_servers.other]\ncommand = "other"\n';
  const replace = text => replaceTomlTable(text, table, body);
  for (const [before, after] of [
    ["", body + "\n"], [unrelated, unrelated + "\n" + body + "\n"],
    [CODEX_FIXTURE, CODEX_FIXTURE.replace("/old/worktree/bin/brain-run", "/x/brain-run")],
  ]) {
    assert.equal(tomlTableExists(before, table), before === CODEX_FIXTURE);
    assert.equal(replace(before), after);
    assert.equal(replace(after), after);
  }
});

test("JSON registration preserves existing settings and creates a missing map", () => {
  const entry = { command: "/x/brain-run", args: ["fuzzy-brain-mcp.mjs"] };
  const merge = config => mergeMcpServer(config, "fuzzy-brain", entry);
  for (const input of [{ general: {} }, { someSetting: true, mcpServers: { xcode: { command: "xcrun" } } }]) {
    const expected = { ...input, mcpServers: { ...input.mcpServers, "fuzzy-brain": entry } };
    assert.deepEqual(merge(input), expected);
    assert.deepEqual(merge(expected), expected);
  }
});

test("launcher dry run is inert and installation records root, script and executable", t => {
  const homeDir = tempDirectory(t), paths = launcherPaths(homeDir);
  const options = { repoRoot: root, homeDir, nodePath: node };
  installLauncher({ ...options, dryRun: true });
  assert.equal(existsSync(join(homeDir, ".fuzzy-brain")), false);
  assert.equal(installLauncher(options).brainRunPath, paths.brainRunPath);
  assert.equal(read(paths.homeFile).trim(), root);
  assert.equal(read(paths.nodePathFile).trim(), node);
  assert.match(read(paths.brainRunPath), /Stable launcher for Fuzzy Brain/);
});

test("Codex and Cursor dry run, backups, registration and safe refresh", async t => {
  const home = tempDirectory(t);
  const cursor = join(home, ".cursor/mcp.json"), codex = join(home, ".codex/config.toml");
  const nia = { command: "pipx", args: ["run", "nia-mcp-server"], env: { NIA_API_KEY: "nk_FAKESECRET" } };
  mkdir(join(home, ".codex"));
  mkdir(join(home, ".cursor"));
  writeFileSync(codex, CODEX_FIXTURE);
  writeFileSync(cursor, JSON.stringify({ mcpServers: { nia } }));
  const configs = () => [read(codex), read(cursor)];
  const before = configs();
  const dry = await install(home, { dryRun: true });
  assert.deepEqual(configs(), before);
  assert.equal(existsSync(join(home, ".fuzzy-brain")), false);
  assert.doesNotMatch(dry.lines.join("\n"), /napi_FAKETOKEN|nk_FAKESECRET/);
  assert.ok(dry.lines.some(line => line.startsWith("[codex] would write:")));

  const { lines, byId } = await install(home);
  for (const name of ["codex", "cursor"]) assert.equal(byId[name].status, "written");
  for (const name of ["gemini", "claude-desktop", "vscode", "claude-code"]) assert.equal(byId[name].status, "skip");
  assert.match(byId.vscode.detail, /not found/);
  const after = configs(), entries = JSON.parse(after[1]).mcpServers;
  assert.match(after[0], /Bearer napi_FAKETOKEN12345/);
  assert.deepEqual(entries.nia, nia);
  assert.equal(entries["fuzzy-brain"], undefined);
  assert.ok(after[0].includes('[mcp_servers.fuzzy-brain]\ncommand = "/old/worktree/bin/brain-run"'));
  const { brainRunPath, homeFile } = launcherPaths(home);
  assert.ok(brainRunPath.endsWith(".fuzzy-brain/bin/brain-run"));
  for (const name of servers) {
    assert.ok(after[0].includes(`[mcp_servers.${name}]\ncommand = "${brainRunPath}"\nargs = ["${name}-mcp.mjs"]`));
    assert.deepEqual(entries[name], { command: brainRunPath, args: [name + "-mcp.mjs"] });
  }
  const suffix = ".bak-" + new Date().toISOString().slice(0, 10);
  assert.deepEqual([read(codex + suffix), read(cursor + suffix)], before);
  assert.equal(read(homeFile).trim(), runtimePaths(home).runtimeRoot);
  assert.ok(lines.includes("runtime is at abc1234 a commit on main"));
  assert.ok(lines.some(line => line.includes("For any other MCP-compatible agent")));
  assert.ok(lines.some(line => line.startsWith("[runtime] note: 3 untracked file(s)")));
  await install(home);
  assert.deepEqual(configs(), after);
});

test("only selected agents get config files", async t => {
  const home = tempDirectory(t);
  for (const name of [".codex", ".cursor"]) mkdir(join(home, name));
  const { byId } = await install(home, { only: ["codex"] });
  assert.equal(byId.codex.status, "written");
  assert.equal(byId.cursor, undefined);
  assert.equal(existsSync(join(home, ".cursor/mcp.json")), false);
});

test("Claude CLI registration executes both commands for each server only after dry run", async t => {
  const home = tempDirectory(t), calls = [];
  const options = { hasCli: () => true, runCli: args => calls.push(args) };
  await install(home, { ...options, dryRun: true });
  assert.deepEqual(calls, []);
  await install(home, options);
  assert.deepEqual(calls, servers.flatMap(name => [
    ["mcp", "remove", name, "-s", "user"],
    ["mcp", "add", name, "-s", "user", "--", launcherPaths(home).brainRunPath, name + "-mcp.mjs"],
  ]));
  assert.equal(existsSync(join(home, ".claude.json")), false);
});

test("Claude fallback recognizes a bare directory and existing configs preserve sibling servers", async t => {
  const home = tempDirectory(t), path = join(home, ".claude.json");
  mkdir(join(home, ".claude"));
  assert.equal((await install(home)).byId["claude-code"].status, "written");
  assert.ok(existsSync(path));
  const vscode = join(home, "Library/Application Support/Code/User");
  mkdir(vscode);
  const xcode = { type: "stdio", command: "xcrun", args: ["mcpbridge"], env: {} };
  for (const file of [path, join(vscode, "mcp.json")]) writeFileSync(file, JSON.stringify({ numStartups: 42, mcpServers: { xcode } }));
  assert.equal((await install(home)).byId.vscode.status, "written");
  for (const file of [path, join(vscode, "mcp.json")]) {
    const config = JSON.parse(read(file));
    assert.equal(config.numStartups, 42);
    assert.deepEqual(config.mcpServers.xcode, xcode);
    for (const name of servers) {
      const extra = file === path ? { type: "stdio", env: {} } : {};
      assert.deepEqual(config.mcpServers[name], { ...extra, command: launcherPaths(home).brainRunPath, args: [name + "-mcp.mjs"] });
    }
  }
});

test("source readiness distinguishes local warnings from a missing or stale main", () => {
  const check = changes => checkSourceReady({ hasMain: true, behindCount: 0, ...changes });
  assert.deepEqual(check(), { ok: true, warnings: [], problems: [] });
  for (const [changes, warning] of [
    [{ trackedChanges: ["M scripts/brain.mjs"] }, /1 uncommitted change\(s\).*built from committed main and will not have them/],
    [{ aheadCount: 2 }, /2 commit\(s\) ahead of origin\/main.*never pushed/],
    [{ untracked: ["docs/scratch.md"] }, /1 untracked file\(s\)/],
    [{ behindCount: null }, /no origin\/main ref/],
  ]) {
    const state = check(changes);
    assert.equal(state.ok, true);
    assert.deepEqual(state.problems, []);
    assert.match(state.warnings[0], warning);
  }
  const stale = check({ behindCount: 3 }), missing = check({ hasMain: false });
  assert.equal(stale.ok, false);
  assert.match(stale.problems[0].what, /3 commit\(s\) behind origin\/main/);
  assert.match(stale.problems[0].fix, /git fetch origin/);
  assert.equal(missing.ok, false);
  assert.match(missing.problems[0].what, /no local main branch/);
  assert.equal(check({ hasMain: false, behindCount: 2 }).problems.length, 2);
});

test("source state reads the local commit and remote drift without fetching", () => {
  const dirty = ["M scripts/brain.mjs"], untracked = ["docs/scratch.md"];
  const { git, calls } = fakeGit({ dirty, untracked, ahead: 1, behind: 4 });
  assert.deepEqual(readSourceState({ sourceRoot: root, git }), {
    hasMain: true, trackedChanges: dirty, untracked, aheadCount: 1, behindCount: 4, commit: "abc1234", subject: "land the thing",
  });
  assert.ok(!calls.some(c => c.args[0] === "fetch"));
  const unknown = readSourceState({ sourceRoot: root, git: fakeGit({ hasRemoteMain: false }).git });
  assert.equal(unknown.behindCount, null);
  assert.equal(unknown.aheadCount, null);
});

test("dependencies reinstall for fresh clones, missing packages and substantive changes", () => {
  const lock = version => JSON.stringify({ name: "fuzzy-brain", version, lockfileVersion: 3,
    packages: { "": { name: "fuzzy-brain", version, dependencies: { pg: "^8.0.0" } }, "node_modules/pg": { version: "8.0.0", integrity: "same" } } });
  const check = (lockfileAfter, extra) => needsDependencyInstall({ nodeModulesPresent: true, lockfileBefore: "a", lockfileAfter, ...extra });
  assert.equal(check("a", { freshClone: true }).install, true);
  assert.equal(check("a", { nodeModulesPresent: false }).install, true);
  assert.equal(check("b").install, true);
  assert.match(check("b").reason, /package-lock\.json changed/);
  assert.equal(check("a").install, false);
  assert.match(check("a").reason, /unchanged/);
  const previous = { lockfileBefore: lock("1.0.0") };
  assert.equal(check(lock("1.1.0"), previous).install, false);
  assert.equal(check(lock("1.1.0").replace('"integrity":"same"', '"integrity":"changed"'), previous).install, true);
});

function runtime(t, state) {
  const homeDir = tempDirectory(t), sourceRoot = tempDirectory(t), installed = [];
  const { git, calls } = fakeGit(state);
  const sync = dryRun => syncRuntime({ sourceRoot, homeDir, git, dryRun, npmInstall: cwd => installed.push(cwd) });
  return { homeDir, sourceRoot, installed, calls, sync, ...runtimePaths(homeDir) };
}

test("dry run leaves no runtime and cloning committed main copies the environment even during edits", t => {
  const { homeDir, sourceRoot, installed, calls, sync, runtimeRoot, envFile } = runtime(t, { dirty: ["M scripts/brain.mjs"] });
  const contents = "DATABASE_URL=postgres://fake/db\n";
  writeFileSync(join(sourceRoot, ".env.local"), contents);
  const dry = sync(true);
  assert.equal(dry.action, "clone");
  assert.equal(dry.commit, "abc1234");
  assert.equal(existsSync(join(homeDir, ".fuzzy-brain")), false);
  assert.deepEqual(calls.filter(c => ["clone", "fetch", "checkout", "reset", "remote"].includes(c.args[0])), []);
  assert.deepEqual(installed, []);
  const result = sync();
  assert.deepEqual(calls.find(c => c.args[0] === "clone").args, ["clone", "--local", "--branch", "main", sourceRoot, runtimeRoot]);
  assert.equal(result.action, "clone");
  assert.equal(result.commit, "abc1234");
  assert.equal(result.subject, "land the thing");
  assert.equal(result.dependencies.install, true);
  assert.deepEqual(installed, [runtimeRoot]);
  assert.equal(read(envFile), contents);
  assert.match(result.warnings[0], /1 uncommitted change\(s\)/);
});

test("refresh follows the moved source and retains installed modules", t => {
  const { homeDir, sourceRoot, installed, calls, sync, runtimeRoot, gitDir, nodeModules, lockfile } = runtime(t);
  const launch = () => resolveLaunchRoot({ homeDir, fallbackRoot: root });
  assert.equal(launch(), root);
  mkdir(gitDir);
  mkdir(nodeModules);
  assert.equal(launch(), runtimeRoot);
  writeFileSync(lockfile, '{"lockfileVersion":3}\n');
  const result = sync();
  const verbs = calls.filter(c => c.cwd === runtimeRoot).map(c => c.args.join(" "));
  for (const command of ["remote set-url origin " + sourceRoot, "fetch --quiet origin main", "checkout --quiet --force -B main FETCH_HEAD"]) {
    assert.ok(verbs.includes(command), command);
  }
  assert.ok(!verbs.some(verb => verb.startsWith("clean")));
  assert.equal(result.action, "update");
  assert.equal(result.dependencies.install, false);
  assert.deepEqual(installed, []);
});

test("runtime guards refuse a stale source and a non-clone destination", t => {
  const stale = runtime(t, { behind: 2 });
  assert.throws(() => stale.sync(), err => err instanceof SourceNotReadyError && /2 commit\(s\) behind origin\/main/.test(err.message));
  assert.equal(existsSync(stale.runtimeRoot), false);
  const other = runtime(t);
  mkdir(other.runtimeRoot);
  assert.throws(() => other.sync(), /is not a git clone/);
});

test("runtime-only preserves configs and launcher, dev mode warns twice and incompatible options fail", async t => {
  const home = tempDirectory(t), path = join(home, ".codex/config.toml");
  mkdir(join(home, ".codex"));
  writeFileSync(path, CODEX_FIXTURE);
  await assert.rejects(install(home, { dev: true, runtimeOnly: true }), /opposite things/);
  assert.equal(existsSync(join(home, ".fuzzy-brain")), false);
  const only = await install(home, { runtimeOnly: true });
  assert.deepEqual(Object.keys(only.byId), ["runtime"]);
  assert.equal(read(path), CODEX_FIXTURE);
  assert.equal(existsSync(launcherPaths(home).homeFile), false);
  assert.ok(only.lines.includes("runtime is at abc1234 a commit on main"));
  assert.ok(only.lines.some(line => line.startsWith("[runtime] note: 3 untracked file(s)")));
  const dev = await install(home, { dev: true });
  assert.equal(read(launcherPaths(home).homeFile).trim(), root);
  assert.equal(dev.byId.runtime.status, "skip");
  assert.equal(dev.lines.filter(line => line.startsWith("WARNING: --dev")).length, 2);
  assert.match(dev.lines.join("\n"), /Whatever branch that checkout is on is the brain every agent gets/);
});

test("parseArgs reads the runtime flags alongside the ones that already existed", () => {
  assert.deepEqual(parseArgs([]), { dryRun: false, dev: false, runtimeOnly: false, only: null });
  assert.deepEqual(parseArgs(["--dry-run", "--only", "codex,cursor"]), { dryRun: true, dev: false, runtimeOnly: false, only: ["codex", "cursor"] });
  assert.equal(parseArgs(["--dev"]).dev, true);
  assert.equal(parseArgs(["--runtime-only"]).runtimeOnly, true);
});
