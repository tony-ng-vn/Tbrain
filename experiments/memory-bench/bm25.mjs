// A reference ranker over a question's candidate histories, without answer labels.
// Compare session scoring to the strongest individual turn in each session.
import { tokenize, stem, STOPWORDS } from "../../scripts/lib/retrieval/text.mjs";

export function rankSessions(question, histories) {
  const terms = new Set(tokenize(question).terms.filter(t => !STOPWORDS.has(t)).map(stem));
  const df = new Map();
  const tokens = new Map();
  const docs = histories.map((turns, index) => {
    const counts = new Map();
    let size = 0;
    const parts = turns.map(({ content }) => {
      const words = tokenize(content).terms;
      size += words.length;
      const hits = new Map();
      for (const word of words) {
        if (!tokens.has(word)) tokens.set(word, stem(word));
        const term = tokens.get(word);
        if (!terms.has(term)) continue;
        for (const map of [counts, hits]) map.set(term, (map.get(term) ?? 0) + 1);
      }
      return { size: words.length, counts: hits };
    });
    for (const term of counts.keys()) df.set(term, (df.get(term) ?? 0) + 1);
    return { index, size, counts, parts };
  });
  const total = docs.reduce((sum, doc) => sum + doc.size, 0);
  const mean = total / docs.length;
  const turnMean = total / docs.reduce((sum, doc) => sum + doc.parts.length, 0);
  function score({ size, counts }, avg) {
    let value = 0;
    for (const [term, n] of counts) {
      const idf = Math.log((docs.length + 1) / (df.get(term) + 0.5));
      value += idf * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * size / avg));
    }
    return value;
  }
  const ranked = docs.map(doc => {
    const session = score(doc, mean);
    const best = Math.max(0, ...doc.parts.map(part => score(part, turnMean)));
    return { index: doc.index, session, combined: session + best };
  });
  const top = field => ranked.filter(r => r[field] > 0)
    .sort((a,b) => b[field] - a[field] || a.index - b.index).slice(0,10).map(r => r.index);
  return { bm25: top("session"), combined: top("combined") };
}
