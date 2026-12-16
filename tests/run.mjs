// Keep the shared brain_dev fixtures and embedding users sequential.
// Other files use disposable databases, local mocks or pure computations.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";

const serial = new Set([
  "db", "embed-sweep", "embeddings", "evidence-fidelity-eval", "evidence-schema",
  "recall", "recall-lab-db", "retrieval-schema", "temporal-cli",
].map(name => name + ".test.mjs"));
const files = readdirSync("tests").filter(name => name.endsWith(".test.mjs")).sort();
if (!files.length) throw new Error("No test files found");
const jobs = process.env.RECALL_BENCH_HEAVY === "1" ? 1 : Math.min(4, availableParallelism());
for (const shared of [false, true]) {
  const group = files.filter(name => serial.has(name) === shared);
  if (!group.length) continue;
  const result = spawnSync(process.execPath, [
    "--test", "--test-concurrency=" + (shared ? 1 : jobs), ...process.argv.slice(2),
    ...group.map(name => "tests/" + name),
  ], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  if (result.signal) break;
}
