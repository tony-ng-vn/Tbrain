// Keep the shared brain_dev fixtures and embedding users sequential.
// Other files use disposable databases, local mocks or pure computations.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";

const serial = new Set([
  "db", "embed-sweep", "embeddings", "evidence-fidelity-eval", "evidence-schema",
  "recall", "retrieval-schema", "temporal-cli",
].map(name => name + ".test.mjs"));
const files = readdirSync("tests").filter(name => name.endsWith(".test.mjs")).sort();
if (!files.length) throw new Error("No test files found");
const capacity = availableParallelism();
const jobs = Math.min(4, capacity);
// Interactive and file reporters need exclusive access to their destinations.
const overlap = capacity > jobs && !process.argv.slice(2).some(arg =>
  arg.startsWith("--watch") || arg.startsWith("--test-reporter-destination"));
const report = [];

async function run(shared, concurrency) {
  const group = files.filter(name => serial.has(name) === shared);
  if (!group.length) return;
  const child = spawn(process.execPath, [
    "--test", "--test-concurrency=" + concurrency, ...process.argv.slice(2),
    ...group.map(name => "tests/" + name),
  ], { stdio: ["inherit", shared && overlap ? "pipe" : "inherit", "inherit"] });
  // Preserve the two complete reports even if the shared lane finishes first.
  child.stdout?.on("data", chunk => report.push(chunk));
  const [status, signal] = await once(child, "close");
  if (status !== 0) process.exitCode = status ?? 1;
  return signal;
}

if (overlap) {
  await Promise.all([run(false, jobs), run(true, 1)]);
  for (const chunk of report) process.stdout.write(chunk);
} else {
  const interrupted = await run(false, jobs);
  if (!interrupted) await run(true, 1);
}
