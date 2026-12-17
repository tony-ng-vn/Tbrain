import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { tempDirectory } from "./helpers/temp-directory.mjs";
import { connect } from "./helpers/transport.mjs";
import { pathToFileURL } from "node:url";

test("standalone package omits model dependencies and exposes only model-free search", async t=>{
  const dir=join(tempDirectory(t),"standalone");
  const build=()=>execFileSync(process.execPath,["scripts/package-archive.mjs",dir],{stdio:"pipe"});
  build();
  assert.throws(build);
  assert.deepEqual(readdirSync(dir).sort(),["package-lock.json","package.json","scripts"]);
  const manifest=JSON.parse(readFileSync(join(dir,"package.json")));
  assert.deepEqual(Object.keys(manifest.dependencies).sort(),["@modelcontextprotocol/sdk","chrono-node","pg","zod"]);
  assert.equal(manifest.devDependencies,undefined);
  assert.equal(manifest.private,true);
  assert.equal(manifest.tbrainModelFree,true);
  // Reuse the CI dependencies for schema checks. A separate clean install
  // exercises the packaged lock without a parent node_modules directory.
  symlinkSync(resolve("node_modules"),join(dir,"node_modules"),"junction");
  const help=JSON.parse(execFileSync(process.execPath,["scripts/tbrain.mjs","search","--help"],{cwd:dir}));
  assert.doesNotMatch(help.usage,/hybrid|blend|rerank/);
  const modes=["literal","exact","episodes"];
  assert.deepEqual(help.input_schema.properties.mode.enum,modes);
  const {createTbrainServer}=await import(pathToFileURL(join(dir,"scripts/tbrain-mcp.mjs")));
  const server=await connect(t,createTbrainServer({}, {localHybrid:true}));
  const search=(await server.list()).find(r=>r.name==="search_archive");
  assert.deepEqual(search.inputSchema.properties.mode.enum,modes);
  assert.doesNotMatch(search.description,/hybrid|rerank/i);
});
