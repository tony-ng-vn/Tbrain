// Build a deployment directory without loading configuration or touching
// the database. Use only tracked code paths, never a recursive directory copy.
import { execFileSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv.length!==3 || !process.argv[2]) throw Error("Supply a new output directory");
const root=fileURLToPath(new URL("../",import.meta.url));
const dest=resolve(process.argv[2]);
const source=JSON.parse(readFileSync(join(root,"package.json")));
const packages=["@modelcontextprotocol/sdk","chrono-node","pg","zod"];
const dependencies=Object.fromEntries(packages.map(name=>{
  if (!source.dependencies[name]) throw Error("Missing dependency "+name);
  return [name,source.dependencies[name]];
}));
const manifest={
  name:source.name,version:source.version,type:"module",private:true,tbrainModelFree:true,
  scripts:{tbrain:source.scripts.tbrain,"tbrain:mcp":source.scripts["tbrain:mcp"],mcp:source.scripts.mcp},
  dependencies,
};
// New repository files stay out of the distribution unless explicitly needed.
const files=["brain","recall","fuzzy-brain-mcp","tbrain","tbrain-mcp"].map(name=>"scripts/"+name+".mjs");
for (const name of [
  "citation-focus","embedding-config","episode-search","evidence-provenance","index-status",
  "memory-writes","observation-envelope","operation-cli","operation-context","operation-feedback",
  "operation-journal","operation-metadata","operation-safety","operation-sqlite","operation-tools",
  "operation-transport","read-projection","recall-scope","retrieval/config","retrieval/dates",
  "retrieval/excerpt","retrieval/features","retrieval/fuse","retrieval/rerank","retrieval/text",
  "runtime-profile","session-parser","session-sync","source-text-cache","story-passages",
  "tbrain-help","tbrain-store","tbrain-transfer","temporal",
]) files.push("scripts/lib/"+name+".mjs");
files.push("package-lock.json");
execFileSync("git",["ls-files","--error-unmatch","--",...files],{cwd:root,stdio:"pipe"});
mkdirSync(dest,{mode:0o700});
for (const file of files) {
  const path=join(root,file);
  if (!lstatSync(path).isFile()) throw Error("Expected a regular file at "+file);
  mkdirSync(dirname(join(dest,file)),{recursive:true});
  copyFileSync(path,join(dest,file));
}
writeFileSync(join(dest,"package.json"),JSON.stringify(manifest,null,2)+"\n");
// Let npm prune the existing lock offline, without installing or running packages.
execFileSync("npm",["install","--package-lock-only","--offline","--ignore-scripts","--no-audit","--no-fund"],
  {cwd:dest,stdio:"pipe"});
console.log(JSON.stringify({directory:dest,version:manifest.version,modelFree:true}));
