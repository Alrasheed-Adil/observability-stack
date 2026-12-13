'use strict';
const { trace } = require('@opentelemetry/api');
const { createChaos } = require('./lib/chaos');
const { createObservability } = require('./lib/observability');
const { createServer, readJson } = require('./lib/server');

const SERVICE = process.env.OTEL_SERVICE_NAME ?? 'payments-api';
const PORT = Number(process.env.PORT ?? 3001);
const obs = createObservability(SERVICE);
const chaos = createChaos({
  failureRate: process.env.FAILURE_RATE ?? 0.01,
  extraLatencyMs: process.env.EXTRA_LATENCY_MS ?? 0,
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const routes = {
  /** Pretends to charge a card at an upstream bank: 40-160 ms, failing at the configured rate. */
  'POST /charge': async (req) => {
    const { orderId, amount } = await readJson(req);
    if (!orderId || !Number.isInteger(amount) || amount <= 0) {
      return { status: 400, body: { error: 'orderId and a positive integer amount are required' } };
    }
    const span = trace.getActiveSpan();
    span?.setAttributes({ 'order.id': orderId, 'payment.amount': amount });

    await sleep(chaos.delayMs(40, 120));
    if (chaos.shouldFail()) {
      span?.addEvent('bank_declined_with_error');
      obs.logger.error({ orderId, amount }, 'upstream bank error');
      return { status: 500, body: { error: 'Upstream bank error' } };
    }
    return { status: 200, body: { orderId, status: 'charged', amount } };
  },

  'GET /chaos': async () => ({ body: chaos.get() }),

  /** Fault injection, used by scripts/chaos.sh and the CI smoke test. Disabled unless CHAOS_ENABLED=true. */
  'POST /chaos': async (req) => {
    if (process.env.CHAOS_ENABLED !== 'true') return { status: 403, body: { error: 'Chaos is disabled' } };
    const next = chaos.set(await readJson(req));
    obs.logger.warn({ chaos: next }, 'chaos settings changed');
    return { body: next };
  },
};

createServer({ obs, routes }).listen(PORT, () => obs.logger.info({ port: PORT }, `${SERVICE} listening`));
