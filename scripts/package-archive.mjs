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
const files=execFileSync("git",["ls-files","-z","--","scripts/lib/*.mjs"],{cwd:root,encoding:"utf8"})
  .split("\0").filter(Boolean);
if (!files.includes("scripts/lib/runtime-profile.mjs")) throw Error("Use a Tbrain Git checkout");
for (const script of ["brain","recall","fuzzy-brain-mcp","tbrain","tbrain-mcp"]) files.push("scripts/"+script+".mjs");
// npm ci uses the subset declared in the new manifest from the full lock.
files.push("package-lock.json");
mkdirSync(dest,{mode:0o700});
for (const file of files) {
  const path=join(root,file);
  if (!lstatSync(path).isFile()) throw Error("Expected a regular file at "+file);
  mkdirSync(dirname(join(dest,file)),{recursive:true});
  copyFileSync(path,join(dest,file));
}
writeFileSync(join(dest,"package.json"),JSON.stringify(manifest,null,2)+"\n");
console.log(JSON.stringify({directory:dest,version:manifest.version,modelFree:true}));
