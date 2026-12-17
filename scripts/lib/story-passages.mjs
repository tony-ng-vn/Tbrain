// One bounded set of readable excerpts per approved node. Store UTF-16 offsets
// so a client can use body.slice(start, end) without converting code points.
import { EMBED_CHAR_CAP, NODE_EMBEDDING_CONFIG, WEIGHTS_DTYPE } from "./embedding-config.mjs";

const width = Math.min(384, EMBED_CHAR_CAP);
export const STORY_PROFILE = NODE_EMBEDDING_CONFIG + ":body-three-v1:" + width;
export const storyPassagesEnabled = () => process.env.TBRAIN_STORY_PASSAGES === "1";

// A byte bound is cheap on toasted text. It can select extra multilingual
// stories but cannot miss a body longer than the model's UTF-16 cutoff.
export const pendingStory = profile => `(octet_length(body) > ${EMBED_CHAR_CAP}
  and (story_profile is distinct from ${profile} or story_revision is distinct from reading_revision
    or story_embeddings is null or story_offsets is null))`;

export function storyWindows(body) {
  const mid = Math.floor(body.length / 2);
  let first, middle, last;
  for (const match of body.matchAll(/[^\r\n]+/g)) {
    const text = match[0].trim();
    if (!text) continue;
    const start = match.index + match[0].indexOf(text);
    last = { start, end: start + text.length };
    first ??= last;
    if (!middle || start <= mid) middle = last;
  }
  if (!first) return [];
  const result = [];
  for (const [line, target] of [[first, 0], [middle, mid - Math.floor(width / 2)], [last, body.length]]) {
    let start = Math.max(line.start, Math.min(target, line.end - width));
    let end = Math.min(line.end, start + width);
    if (start > line.start) {
      const space = body.slice(start, start + Math.floor(width / 4)).search(/\s/);
      if (space >= 0) start += space + 1;
      else if (/[\uDC00-\uDFFF]/.test(body[start])) start++;
    }
    if (end < line.end) {
      const space = body.lastIndexOf(" ", end);
      if (space > end - width / 4) end = space;
      else if (/[\uD800-\uDBFF]/.test(body[end - 1])) end--;
    }
    if (end > start && !result.some(r => r.start === start && r.end === end)) {
      result.push({ start, end, text: body.slice(start, end) });
    }
  }
  return result;
}

// Only identical windows of this one revision share a vector. The database
// stores offsets plus vectors, never a second copy of the readable text.
export async function embedStory(body, embed) {
  const windows = storyWindows(body);
  const texts = [...new Set(windows.map(w => w.text))];
  const vectors = [];
  if (WEIGHTS_DTYPE === "q8") {
    for (const text of texts) vectors.push(...await embed([text]));
  } else if (texts.length) vectors.push(...await embed(texts));
  if (texts.length !== vectors.length) throw new Error("Missing story vectors");
  return windows.map(w => ({ ...w, vector: vectors[texts.indexOf(w.text)] }));
}
