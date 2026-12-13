'use strict';

/**
 * Fault injection for demos: how often requests fail and how much latency to add.
 * Lets you break a service on purpose and watch the dashboards, alerts and traces react.
 */
function createChaos(initial = {}) {
  let state = normalize({ failureRate: 0, extraLatencyMs: 0, ...initial });

  return {
    get: () => ({ ...state }),
    set: (input) => {
      state = normalize({ ...state, ...input });
      return { ...state };
    },
    shouldFail: (random = Math.random) => random() < state.failureRate,
    delayMs: (baseMs, jitterMs, random = Math.random) => Math.round(baseMs + random() * jitterMs + state.extraLatencyMs),
  };
}

function normalize({ failureRate, extraLatencyMs }) {
  const rate = Number(failureRate);
  const latency = Number(extraLatencyMs);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw Object.assign(new Error('failureRate must be a number between 0 and 1'), { status: 400 });
  }
  if (!Number.isFinite(latency) || latency < 0 || latency > 10_000) {
    throw Object.assign(new Error('extraLatencyMs must be between 0 and 10000'), { status: 400 });
  }
  return { failureRate: rate, extraLatencyMs: Math.round(latency) };
}

module.exports = { createChaos };
