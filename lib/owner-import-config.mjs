export function ownerImportConfigured(env) {
  return env.TBRAIN_ALLOW_CAPTURE==="1" && !!env.TBRAIN_ALLOWED_SOURCE_IDS?.trim() &&
    /^https:\/\/[a-z0-9.-]+$/.test(env.TBRAIN_WRITER_ORIGIN ?? "") &&
    env.TBRAIN_WRITER_ORIGIN!==env.TBRAIN_ORIGIN;
}
