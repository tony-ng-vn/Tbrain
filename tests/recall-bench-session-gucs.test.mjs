// Pool startup options must reach every physical connection.
// Queries with different settings still need a per-query override.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { sessionSqlFor, shouldIssueSessionSql, toStartupOptions } from '../experiments/recall-bench/lib/safety.mjs';
import { vectorSessionSettings } from '../experiments/recall-bench/engine.mjs';
import { config, resolveTier } from '../experiments/recall-bench/config.mjs';

test('startup options support one or several SET statements', () => {
  assert.equal(toStartupOptions('SET hnsw.ef_search = 40'), '-c hnsw.ef_search=40');
  assert.equal(
    toStartupOptions('SET ivfflat.probes = 8; SET hnsw.iterative_scan = relaxed_order'),
    '-c ivfflat.probes=8 -c hnsw.iterative_scan=relaxed_order',
  );
});

test('a pool skips only the settings it pinned at startup', () => {
  const pool = {};
  const probes = 'SET ivfflat.probes = 8';
  assert.equal(shouldIssueSessionSql(pool, probes), true);
  sessionSqlFor(pool, probes);
  assert.equal(pool.__benchSessionSql, probes);
  assert.equal(shouldIssueSessionSql(pool, probes), false);

  const quality = { __benchSessionSql: 'SET hnsw.ef_search = 400' };
  assert.equal(shouldIssueSessionSql(quality, 'SET hnsw.ef_search = 800'), true);
});

// Invalid startup options can silently become defaults before pgvector loads.
// The supported configurations are exercised in recall-bench-scale-lanes.
test('ef_search must stay in range for scale and filtered quality profiles', () => {
  for (const value of [0, 4000]) {
    const cfg = structuredClone(config);
    cfg.lanes.scale.efSearch = value;
    assert.throws(() => vectorSessionSettings(resolveTier('rehearsal1m'), cfg, false), /1\.\.1000/);
  }
  const cfg = structuredClone(config);
  cfg.lanes.filteredEfSearch = 2000;
  assert.throws(() => vectorSessionSettings(resolveTier('quality50k'), cfg, true), /1\.\.1000/);
});
