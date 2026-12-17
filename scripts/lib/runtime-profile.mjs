import { readFileSync } from "node:fs";

const manifest=JSON.parse(readFileSync(new URL("../../package.json",import.meta.url),"utf8"));
export const modelFree=manifest.tbrainModelFree===true;

// The portable distribution omits the inference implementation entirely.
export async function optionalQueryVector(query) {
  if (modelFree) return null;
  const { embedQueryCached }=await import("./embeddings.mjs");
  return embedQueryCached(query);
}
