'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createChaos } = require('../lib/chaos');

test('fails at the configured rate', () => {
  const chaos = createChaos({ failureRate: 0.25 });
  assert.equal(chaos.shouldFail(() => 0.2), true);
  assert.equal(chaos.shouldFail(() => 0.3), false);
});

test('never fails at rate 0 and always fails at rate 1', () => {
  assert.equal(createChaos({ failureRate: 0 }).shouldFail(() => 0), false);
  assert.equal(createChaos({ failureRate: 1 }).shouldFail(() => 0.999), true);
});

test('adds the extra latency on top of base and jitter', () => {
  const chaos = createChaos({ extraLatencyMs: 500 });
  assert.equal(chaos.delayMs(40, 100, () => 0.5), 590);
});

test('updates settings partially and rejects invalid values', () => {
  const chaos = createChaos();
  assert.deepEqual(chaos.set({ failureRate: 0.5 }), { failureRate: 0.5, extraLatencyMs: 0 });
  assert.throws(() => chaos.set({ failureRate: 2 }), /between 0 and 1/);
  assert.throws(() => chaos.set({ extraLatencyMs: -1 }), /between 0 and 10000/);
  assert.equal(chaos.get().failureRate, 0.5, 'a rejected update leaves the old settings in place');
});
