// Postgres truncates identifiers at 63 bytes. Long schema names previously
// made vector-gated queries collide with their ungated counterparts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRetrievalSql } from '../experiments/recall-bench/engine.mjs';
import { config, resolveTier } from '../experiments/recall-bench/config.mjs';

const PG_NAME_LIMIT = 63;

// The two profiles that differ only in vectorGate -- the pair that actually
// collided -- plus a long schema to push them over the limit.
function namesFor(schema) {
  const tier = { ...resolveTier('rehearsal1m'), schema };
  const base = config.profiles.tunedScale;
  return [
    buildRetrievalSql(tier, base, config).name,
    buildRetrievalSql(tier, { ...base, vectorGate: true }, config).name,
  ];
}

test('both gate variants keep distinct, bounded names across schemas', () => {
  const schemas = ['bench_r1m', 'bench_x10m', 'bench_bs_bulkspill1m', 'b'.repeat(60),
    'bench_' + 'a'.repeat(50), 'bench_' + 'b'.repeat(50)];
  const names = schemas.flatMap(namesFor);
  for (const name of names) {
    assert.ok(Buffer.byteLength(name, 'utf8') <= PG_NAME_LIMIT, name);
  }
  assert.equal(new Set(names).size, names.length, 'different profiles or schemas must never collide');
  assert.equal(names[0], 'retrieve_bench_r1m_andorvector_wquery-dependent_f1_r1');
});
