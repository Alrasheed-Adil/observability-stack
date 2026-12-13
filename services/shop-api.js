'use strict';
const { randomUUID } = require('node:crypto');
const { trace } = require('@opentelemetry/api');
const { createObservability } = require('./lib/observability');
const { createServer, readJson } = require('./lib/server');

const SERVICE = process.env.OTEL_SERVICE_NAME ?? 'shop-api';
const PORT = Number(process.env.PORT ?? 3000);
const PAYMENTS_URL = process.env.PAYMENTS_URL ?? 'http://localhost:3001';
const obs = createObservability(SERVICE);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PRODUCTS = [
  { id: 'p-100', name: 'Home cleaning (2h)', price: 15_000 },
  { id: 'p-200', name: 'Deep cleaning (4h)', price: 35_000 },
  { id: 'p-300', name: 'AC cleaning', price: 12_000 },
];

const routes = {
  'GET /products': async () => {
    await sleep(5 + Math.random() * 20); // a "database" read
    return { body: PRODUCTS };
  },

  /**
   * Validates the cart and calls payments-api. The fetch call is traced automatically, so one trace
   * shows shop-api and payments-api together, and a failure downstream is visible here as a 502.
   */
  'POST /checkout': async (req) => {
    const { productId } = await readJson(req);
    const product = PRODUCTS.find((p) => p.id === productId);
    if (!product) return { status: 400, body: { error: 'Unknown productId' } };

    const orderId = randomUUID();
    trace.getActiveSpan()?.setAttributes({ 'order.id': orderId, 'product.id': product.id });

    const res = await fetch(`${PAYMENTS_URL}/charge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, amount: product.price }),
      signal: AbortSignal.timeout(2_000),
    }).catch((err) => {
      obs.logger.error({ err: err.message, orderId }, 'payments-api unreachable');
      return null;
    });

    if (!res || !res.ok) {
      obs.logger.error({ orderId, upstreamStatus: res?.status }, 'checkout failed: payment not completed');
      return { status: 502, body: { error: 'Payment failed', orderId } };
    }
    obs.logger.info({ orderId, productId }, 'order placed');
    return { status: 201, body: { orderId, status: 'placed' } };
  },
};

createServer({ obs, routes }).listen(PORT, () => obs.logger.info({ port: PORT }, `${SERVICE} listening`));
