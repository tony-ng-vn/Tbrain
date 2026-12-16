import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function tempDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), "tbrain-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
