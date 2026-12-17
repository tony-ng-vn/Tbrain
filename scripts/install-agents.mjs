// Register missing Tbrain launchers only. A configured server may carry custom
// grants, restrictions or a disabled flag. Never print its configuration.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installLauncher } from "./lib/agent-launcher.mjs";
import { syncRuntime as defaultSyncRuntime } from "./lib/agent-runtime.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const script = "tbrain-mcp.mjs";
const configured = id => skip(id, "existing Tbrain configuration preserved");

function skip(id, reason) {
  return { id, status: "skip", detail: reason };
}
function planned(id, detail) {
  return { id, status: "would-write", detail };
}
function written(id, detail) {
  return { id, status: "written", detail };
}

function backupIfExists(path) {
  if (!existsSync(path)) return;
  const stamp = new Date().toISOString().slice(0, 10);
  copyFileSync(path, `${path}.bak-${stamp}`);
}

function registerJsonAgent({ id, dir, file, brainRunPath, dryRun }) {
  const path = join(dir, file);
  if (!existsSync(dir) || (id === "vscode" && !existsSync(path))) return skip(id, path + " not found");
  const config = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  if (config.mcpServers && Object.hasOwn(config.mcpServers, "tbrain")) return configured(id);
  if (dryRun) return planned(id, "add mcpServers.tbrain in " + path);
  config.mcpServers ??= {};
  if (Array.isArray(config) || Array.isArray(config.mcpServers)) throw new Error("Expected an MCP configuration object");
  config.mcpServers.tbrain = { command: brainRunPath, args: [script],
    ...(id === "claude-code" ? { type: "stdio", env: {} } : {}) };
  backupIfExists(path);
  writeFileSync(path, JSON.stringify(config, null, 2) + "\n", {mode: 0o600});
  return written(id, "updated " + path);
}

function registerCodex({ homeDir, brainRunPath, dryRun }) {
  const dir = join(homeDir, ".codex"), path = join(dir, "config.toml");
  if (!existsSync(dir)) return skip("codex", dir + " not found");
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (/^\s*\[\s*["']?mcp_servers["']?\s*\.\s*["']?tbrain["']?\s*[.\]]/m.test(existing)) return configured("codex");
  if (dryRun) return planned("codex", "append [mcp_servers.tbrain] in " + path);
  backupIfExists(path);
  const entry = ['[mcp_servers.tbrain]', 'command = ' + JSON.stringify(brainRunPath), 'args = ' + JSON.stringify([script])];
  writeFileSync(path, existing + (existing ? "\n" : "") + entry.join("\n") + "\n", {mode: 0o600});
  return written("codex", "updated " + path);
}

function defaultHasClaudeCli() {
  try {
    execFileSync("claude", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function defaultRunCli(args) {
  execFileSync("claude", args, { stdio: "ignore" });
}

function registerClaudeCode({ homeDir, brainRunPath, dryRun, hasCli, runCli }) {
  const claudeJsonPath = join(homeDir, ".claude.json");
  const claudeDir = join(homeDir, ".claude");
  const cliPresent = hasCli();
  if (!cliPresent && !existsSync(claudeJsonPath) && !existsSync(claudeDir)) {
    return skip("claude-code", `no ${claudeJsonPath}, ${claudeDir}, or claude CLI found`);
  }

  if (!cliPresent) return registerJsonAgent({ id: "claude-code", dir: homeDir, file: ".claude.json", brainRunPath, dryRun });
  if (existsSync(claudeJsonPath) && Object.hasOwn(JSON.parse(readFileSync(claudeJsonPath, "utf8")).mcpServers ?? {}, "tbrain")) {
    return configured("claude-code");
  }
  const args = ["mcp", "add", "tbrain", "-s", "user", "--", brainRunPath, script];
  if (dryRun) return planned("claude-code", "claude " + args.join(" "));
  runCli(args);
  return written("claude-code", "registered Tbrain via claude mcp add -s user");
}

function formatResult(result) {
  const label = { skip: "skip", "would-write": "would write", written: "wrote" }[result.status];
  return `[${result.id}] ${label}: ${result.detail}`;
}

// The one line that answers "which version are the agents actually on".
function runtimeLine(runtime, dryRun) {
  if (!runtime) return "runtime: not used (--dev)";
  const verb = dryRun ? "would resolve to" : "is at";
  return `runtime ${verb} ${runtime.commit} ${runtime.subject}`;
}

function genericSnippet(brainRunPath) {
  const snippet = {
    mcpServers: { tbrain: { command: brainRunPath, args: [script] } },
  };
  return [
    "For any other MCP-compatible agent, add this to its config:",
    JSON.stringify(snippet, null, 2),
  ].join("\n");
}

function devWarning(root) {
  return [
    "WARNING: --dev points every coding agent on this Mac at the working checkout",
    `  ${root}`,
    "  Whatever branch that checkout is on is the brain every agent gets, half-finished work included.",
    "  Run `npm run agents:install` with no flags to put the agents back on the pinned runtime.",
  ].join("\n");
}

function describeRuntime(runtime) {
  const deps = runtime.dryRun
    ? (runtime.action === "clone" ? "then npm ci" : "then npm ci only if the lockfile changed")
    : (runtime.dependencies.install
      ? `npm ci (${runtime.dependencies.reason})`
      : `dependencies reused (${runtime.dependencies.reason})`);
  return `${runtime.action} ${runtime.runtimeRoot} at main, ${deps}`;
}

export async function runInstall({
  repoRoot: root = repoRoot,
  homeDir,
  dryRun = false,
  dev = false,
  runtimeOnly = false,
  only = null,
  hasCli = defaultHasClaudeCli,
  runCli = defaultRunCli,
  syncRuntime = defaultSyncRuntime,
  log = console.log,
} = {}) {
  if (dev && runtimeOnly) throw new Error("--dev and --runtime-only ask for opposite things; pick one");

  const results = [];
  let runtime = null;
  if (dev) {
    log(devWarning(root));
    log("");
    results.push(skip("runtime", `--dev: agents follow the working checkout at ${root}`));
  } else {
    runtime = syncRuntime({ sourceRoot: root, homeDir, dryRun });
    for (const warning of runtime.warnings) log(`[runtime] note: ${warning}`);
    results.push(dryRun ? planned("runtime", describeRuntime(runtime)) : written("runtime", describeRuntime(runtime)));
  }

  // The runtime is the whole point of the launcher, so refreshing it alone
  // is a safe no-touch update after landing a change on main.
  if (runtimeOnly) {
    for (const result of results) log(formatResult(result));
    log("");
    log(runtimeLine(runtime, dryRun));
    return results;
  }

  const launchRoot = dev ? root : runtime.runtimeRoot;
  const launcher = installLauncher({ repoRoot: launchRoot, homeDir, dryRun });
  results.push(
    dryRun
      ? planned("launcher", `~/.fuzzy-brain/{home,bin/brain-run,bin/node-path}: home -> ${launchRoot}, node -> ${launcher.nodePath}`)
      : written("launcher", `home -> ${launchRoot}, node -> ${launcher.nodePath}`),
  );

  const brainRunPath = launcher.brainRunPath;
  const agents = [
    { id: "claude-code", run: () => registerClaudeCode({ homeDir, brainRunPath, dryRun, hasCli, runCli }) },
    { id: "codex", run: () => registerCodex({ homeDir, brainRunPath, dryRun }) },
    { id: "cursor", run: () => registerJsonAgent({ id: "cursor", dir: join(homeDir, ".cursor"), file: "mcp.json", brainRunPath, dryRun }) },
    { id: "gemini", run: () => registerJsonAgent({ id: "gemini", dir: join(homeDir, ".gemini"), file: "settings.json", brainRunPath, dryRun }) },
    { id: "claude-desktop", run: () => registerJsonAgent({ id: "claude-desktop", dir: join(homeDir, "Library", "Application Support", "Claude"), file: "claude_desktop_config.json", brainRunPath, dryRun }) },
    { id: "vscode", run: () => registerJsonAgent({ id: "vscode", dir: join(homeDir, "Library", "Application Support", "Code", "User"), file: "mcp.json", brainRunPath, dryRun }) },
  ];

  for (const agent of agents) {
    if (only && !only.includes(agent.id)) continue;
    results.push(agent.run());
  }

  for (const result of results) log(formatResult(result));
  log("");
  log(genericSnippet(brainRunPath));
  log("");
  log(runtimeLine(runtime, dryRun));
  if (dev) log(devWarning(root));
  return results;
}

export function parseArgs(argv) {
  const dryRun = argv.includes("--dry-run");
  const dev = argv.includes("--dev");
  const runtimeOnly = argv.includes("--runtime-only");
  const onlyIndex = argv.indexOf("--only");
  const only = onlyIndex !== -1 && argv[onlyIndex + 1] ? argv[onlyIndex + 1].split(",").map((s) => s.trim()).filter(Boolean) : null;
  return { dryRun, dev, runtimeOnly, only };
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  const { dryRun, dev, runtimeOnly, only } = parseArgs(process.argv.slice(2));
  runInstall({ homeDir: homedir(), dryRun, dev, runtimeOnly, only }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
