'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createObservability } = require('../lib/observability');
const { createServer, matchRoute } = require('../lib/server');

test('matches routes by method and path, ignoring the query string', () => {
  const routes = { 'GET /products': () => {}, 'POST /checkout': () => {} };
  assert.equal(matchRoute(routes, 'GET', '/products?page=2'), 'GET /products');
  assert.equal(matchRoute(routes, 'POST', '/products'), null);
  assert.equal(matchRoute(routes, 'GET', '/toString'), null, 'object prototype keys are not routes');
});

test('records RED metrics for user traffic but not for health checks', async (t) => {
  const obs = createObservability('test-service');
  obs.logger.level = 'silent';
  const routes = {
    'GET /ok': async () => ({ body: { ok: true } }),
    'GET /boom': async () => {
      throw new Error('kaboom');
    },
  };
  const server = createServer({ obs, routes }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  assert.equal((await fetch(`${base}/ok`)).status, 200);
  assert.equal((await fetch(`${base}/boom`)).status, 500);
  assert.equal((await fetch(`${base}/missing`)).status, 404);
  assert.equal((await fetch(`${base}/health`)).status, 200);

  const metrics = await (await fetch(`${base}/metrics`)).text();
  assert.match(metrics, /http_server_requests_total\{route="GET \/ok",method="GET",status="200",service="test-service"\} 1/);
  assert.match(metrics, /http_server_requests_total\{route="GET \/boom",method="GET",status="500",service="test-service"\} 1/);
  assert.match(metrics, /http_server_requests_total\{route="unmatched",method="GET",status="404",service="test-service"\} 1/);
  assert.doesNotMatch(metrics, /route="[^"]*health/);
  assert.match(metrics, /http_server_request_duration_seconds_bucket/);
});

test('hides internal error details from clients but returns 4xx messages', async (t) => {
  const obs = createObservability('test-service');
  obs.logger.level = 'silent';
  const routes = {
    'GET /secret': async () => {
      throw new Error('db password is hunter2');
    },
    'GET /bad': async () => {
      throw Object.assign(new Error('productId is required'), { status: 400 });
    },
  };
  const server = createServer({ obs, routes }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  assert.deepEqual(await (await fetch(`${base}/secret`)).json(), { error: 'Internal error' });
  assert.deepEqual(await (await fetch(`${base}/bad`)).json(), { error: 'productId is required' });
});
