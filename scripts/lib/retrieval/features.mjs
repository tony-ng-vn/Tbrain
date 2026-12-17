// Query features and query-dependent lane weights.

import { STOPWORDS, tokenize, stem } from "./text.mjs";
import { parseDateRange } from "./dates.mjs";
import { retrievalDefaults } from "./config.mjs";

export function parseQueryFeatures(text, vocab, cfg = retrievalDefaults) {
  const w = cfg.weighting;
  const { terms, quoted } = tokenize(text);
  // Years belong to the date parser. Unindexed numbers should not trigger typo search.
  const stems = terms.filter(t => !STOPWORDS.has(t) && !/^\d+$/.test(t)).map(stem);
  const rare = new Set();
  let unknown = 0;
  for (const term of stems) {
    const df = vocab.df.get(term);
    if (!df) unknown++;
    else if (Math.log(vocab.totalDocs / df) >= w.rareIdfFloor) rare.add(term);
  }
  const typoSuspect = terms.length <= w.typoMaxTerms && stems.length > 0 &&
    unknown / stems.length >= w.oovRatioFloor;
  return { terms, quoted, rareTerms: [...rare], typoSuspect, dateRange: parseDateRange(text.toLowerCase(), cfg) };
}

export function laneWeights(features, cfg = retrievalDefaults) {
  const w = cfg.weighting;
  const out = { ...w.base };
  if (features.rareTerms.length) out.and += w.rareTermBoost;
  if (features.typoSuspect) {
    out.and += w.typoBoost.and;
    out.trigram += w.typoBoost.trigram;
  }
  return out;
}
