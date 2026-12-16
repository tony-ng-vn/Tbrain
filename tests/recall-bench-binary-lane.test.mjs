// The candidate ORDER BY must match the index expression verbatim.
// Date and vector gates apply before the exact cosine rerank.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { binaryVectorLaneCtes } from '../experiments/recall-bench/lib/binary-lane.mjs';
import { buildRetrievalSql } from '../experiments/recall-bench/engine.mjs';
import { config, resolveTier } from '../experiments/recall-bench/config.mjs';

const BASE = {
  schema: 'bench_x10m',
  vecParam: '$5',
  dims: 256,
  depth: 30,
  oversample: 20,
  efSearch: 600,
  iterativeScan: 'off',
};

test('binary candidates use the indexed expression and rerank by exact cosine at depth', () => {
  const [cand, lane] = binaryVectorLaneCtes(BASE);
  assert.match(cand, /order by binary_quantize\(m\.embedding\)::bit\(256\) <~> binary_quantize\(\$5::halfvec\)::bit\(256\)/);
  assert.match(cand, /limit 600\b/, 'depth times oversample can reach the beam ceiling');
  assert.match(lane, /from vec_cand/);
  assert.match(lane, /order by embedding <=> \$5::halfvec/);
  assert.match(lane, /limit 30\b/);
  assert.doesNotMatch(lane, /<~>/);
});

test('only an iterative scan may request more rows than the search beam', () => {
  const narrow = { ...BASE, efSearch: 400 };
  assert.throws(() => binaryVectorLaneCtes(narrow), /asks for 600 rows[\s\S]*ef_search is 400/);
  const iterativeScan = 'relaxed_order';
  assert.doesNotThrow(() => binaryVectorLaneCtes({ ...narrow, iterativeScan }));
  const [wider] = binaryVectorLaneCtes({ ...BASE, oversample: 40, iterativeScan });
  assert.match(wider, /limit 1200\b/);
});

test('the date filter and vector gate each apply only to candidate selection', () => {
  const spanClause = '\n    and ($6::daterange is null or m.occurred_at <@ $6::daterange)';
  const vectorGate = '\n    and (select count(*) from and_lane) < 1';
  const [dated, reranked] = binaryVectorLaneCtes({ ...BASE, spanClause });
  assert.match(dated, /occurred_at <@ \$6::daterange/);
  assert.doesNotMatch(reranked, /occurred_at/);

  const [gated, ungated] = binaryVectorLaneCtes({ ...BASE, vectorGate });
  assert.match(gated, /and_lane\) < 1/);
  assert.doesNotMatch(ungated, /and_lane/);
});

test('oversampling requires a positive integer', () => {
  for (const oversample of [0, 1.5]) {
    assert.throws(() => binaryVectorLaneCtes({ ...BASE, oversample }), /oversample must be an integer/);
  }
});

test('the binary profile changes the statement name and leaves the halfvec profile intact', () => {
  const tier = resolveTier('full10m');
  const plain = buildRetrievalSql(tier, config.profiles.tunedScale, config);
  const binary = buildRetrievalSql(tier, config.profiles.tunedScaleBinary, config);
  assert.notEqual(plain.name, binary.name);
  assert.match(binary.name, /_bq$/);
  assert.equal(plain.paramCount, binary.paramCount);
  assert.doesNotMatch(plain.text, /binary_quantize|vec_cand/);
});
