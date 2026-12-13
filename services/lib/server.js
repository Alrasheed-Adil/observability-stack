'use strict';
const http = require('node:http');

/**
 * Finds the handler for a request. Routes are "METHOD /path" keys. Returns the route pattern
 * (used as the metrics label, so it stays low-cardinality) or null for a 404.
 */
function matchRoute(routes, method, url) {
  const path = new URL(url, 'http://localhost').pathname;
  const key = `${method} ${path}`;
  return Object.prototype.hasOwnProperty.call(routes, key) ? key : null;
}

async function readJson(req, limitBytes = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
  }
}

/**
 * A tiny HTTP server: routing, JSON in and out, RED metrics, one access-log line per request,
 * and /health + /metrics built in. Handlers return { status, body }.
 */
function createServer({ obs, routes }) {
  const { logger, registry, requests, duration } = obs;

  return http.createServer(async (req, res) => {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };

    // Infrastructure endpoints are not user traffic: they stay out of the RED metrics and the access log.
    if (req.url === '/health') return send(200, { status: 'ok' });
    if (req.url === '/metrics') return send(200, await registry.metrics(), registry.contentType);

    const started = process.hrtime.bigint();
    const route = matchRoute(routes, req.method, req.url);
    let status = 500;
    try {
      if (!route) {
        status = 404;
        send(404, { error: 'Not found' });
      } else {
        const result = await routes[route](req);
        status = result.status ?? 200;
        send(status, result.body ?? {});
      }
    } catch (err) {
      status = err.status ?? 500;
      if (status >= 500) logger.error({ err, route }, 'request failed');
      send(status, { error: status >= 500 ? 'Internal error' : err.message });
    } finally {
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      const labels = { route: route ?? 'unmatched', method: req.method, status: String(status) };
      requests.inc(labels);
      duration.observe(labels, seconds);
      const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
      logger[level]({ route: labels.route, method: req.method, status, duration_ms: Math.round(seconds * 1000) }, 'request');
    }
  });
}

module.exports = { createServer, matchRoute, readJson };
