// The embedding sweep's batch size, and why it is counted in tokens.
//
// A model call costs tokens, not rows. `padding: true` pads every row in a
// batch up to the longest one, and ONNX sizes its activation arena to that
// product, so a fixed row count silently becomes a memory budget that depends
// entirely on how long the memories happen to be.
//
// The bench tuned 64 rows on tiers whose bodies are 340-400 characters, where
// that is about 6,400 tokens and fits. The real evidence store averages 4,217
// characters, so 64 rows there is roughly 61,000 tokens. Measured on the
// longtail1k tier (bodies around 3,828 characters) with the shipped two-thread
// setting:
//
//   batch    rows/s   peak RSS
//       1      5.02     1.59 GB
//       4      4.89     2.93 GB
//       8      4.76     4.85 GB
//      16      4.35     6.98 GB
//      64      0.23    14.5 GB
//
// Throughput is flat to within noise through 16 and then falls 20x, while
// memory climbs about 0.42 GB per row the whole way. The first attempt to load
// that tier under the old fixed batch embedded none of its 1,000 rows in 50
// minutes. These tests pin the replacement: a budget in tokens, so the batch
// size does not depend on the corpus.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { tokenBatches, BATCH_TOKEN_BUDGET } from '../experiments/recall-bench/load.mjs';
import { EMBED_CHAR_CAP } from '../scripts/lib/embeddings.mjs';

const CHARS_PER_TOKEN = 4;
const bodies = (lens) => lens.map((n) => ({ body: 'x'.repeat(n) }));
const tokensOf = (chars) => Math.max(1, Math.ceil(Math.min(chars, EMBED_CHAR_CAP) / CHARS_PER_TOKEN));

// The cost a batch actually pays: every row is padded to the batch's longest.
const paddedTokens = (rows, idx) => Math.max(...idx.map((i) => tokensOf(rows[i].body.length))) * idx.length;

function assertBounded(rows, batches, budget = BATCH_TOKEN_BUDGET) {
  for (const idx of batches) {
    assert.ok(idx.length > 0, 'no empty batch is emitted');
    assert.ok(paddedTokens(rows, idx) <= budget, `batch of ${idx.length} costs ${paddedTokens(rows, idx)} padded tokens, over the ${budget} budget`);
  }
}

test('every batch respects row order, coverage, padding costs and row limits', () => {
  const cases = [
    { lengths: Array(64).fill(3828), maxWidth: 15 },
    { lengths: Array(64).fill(370), batchCount: 1 },
    { lengths: Array(64).fill(370), maxRows: 64, batchCount: 1 },
    { lengths: Array.from({ length: 64 }, (_, i) => 200 + ((i * 997) % 5800)) },
    { lengths: [200_000, 3800, 3800, 200, 200] },
    { lengths: [200_000], batchCount: 1 },
    { lengths: Array(500).fill(10), maxRows: 64 },
    { lengths: [] },
  ];
  for (const { lengths, maxRows, maxWidth = 64, batchCount } of cases) {
    const rows = bodies(lengths);
    const batches = tokenBatches(rows, maxRows);
    assert.deepEqual(batches.flat(), rows.map((_, i) => i), 'each row appears exactly once in order');
    assertBounded(rows, batches);
    assert.ok(batches.every((batch) => batch.length <= maxWidth), `expected at most ${maxWidth} rows per batch`);
    if (batchCount) assert.equal(batches.length, batchCount);
  }
});
