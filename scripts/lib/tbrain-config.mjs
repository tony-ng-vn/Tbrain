import { z } from "zod";

export function tbrainRuntimeConfig(env = process.env) {
  const ids = (env.TBRAIN_ALLOWED_SOURCE_IDS || "").split(",").map(id => id.trim()).filter(Boolean);
  if (ids.some(id => !z.uuid().safeParse(id).success)) throw new Error("Tbrain source configuration is invalid.");
  const memory = env.TBRAIN_MEMORY_ACCESS;
  if (memory && !["read", "write"].includes(memory)) throw new Error("Invalid Tbrain memory access.");
  return { ...(memory && { memory }), allowCapture: env.TBRAIN_ALLOW_CAPTURE === "1", allowedSourceIds: [...new Set(ids.map(id => id.toLowerCase()))] };
}
