// A measurement window is only worth reading if the wall clock agrees that it
// happened when it claims to have happened. This machine sleeps overnight, and a
// window that spans a sleep reports a plausible-looking QPS with a p50 in the
// hundreds of seconds -- see .out/rehearsal1m/knee-sweep.log, discarded for
// exactly this. assessWindow is the guard that makes such a window self-evidently
// invalid in the report instead of something a reader has to infer.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { assessWindow } from '../experiments/recall-bench/bench-load.mjs';

test('valid windows allow jitter and modest pool teardown time', () => {
  const normal = assessWindow({ expectedSec: 180, wallSec: 181.4, perfSec: 181.4 });
  assert.equal(normal.valid, true);
  assert.ok(normal.overranBy < 0.05);
  assert.equal(normal.reason, null);

  const jitter = assessWindow({ expectedSec: 60, wallSec: 60.4, perfSec: 60.4, maxStallSec: 0.35 });
  assert.equal(jitter.valid, true);
  assert.equal(jitter.reason, null);
  assert.equal(assessWindow({ expectedSec: 180, wallSec: 195, perfSec: 195 }).valid, true);
});

test('a stalled dispatch ticker takes precedence over the overrun it causes', () => {
  const overrun = assessWindow({ expectedSec: 60, wallSec: 1140, perfSec: 1140 });
  assert.equal(overrun.valid, false);
  assert.match(overrun.reason, /overran/);

  const sleep = assessWindow({ expectedSec: 60, wallSec: 720, perfSec: 720, maxStallSec: 659 });
  assert.equal(sleep.valid, false);
  assert.match(sleep.reason, /suspend/);
  assert.doesNotMatch(sleep.reason, /overran/);
});
