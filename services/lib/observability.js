'use strict';
const { trace } = require('@opentelemetry/api');
const pino = require('pino');
const client = require('prom-client');

/**
 * Shared logging and metrics for the demo services.
 *
 * - Logs are JSON on stdout, with the active trace and span ids on every line,
 *   so Grafana can jump from a log line straight to its trace in Tempo.
 * - Metrics follow the RED method (Rate, Errors, Duration) with a `service` label on everything.
 */
function createObservability(service) {
  const logger = pino({
    base: { service },
    messageKey: 'msg',
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    mixin() {
      const span = trace.getActiveSpan();
      if (!span) return {};
      const { traceId, spanId } = span.spanContext();
      return { trace_id: traceId, span_id: spanId };
    },
  });

  const registry = new client.Registry();
  registry.setDefaultLabels({ service });
  client.collectDefaultMetrics({ register: registry });

  const requests = new client.Counter({
    name: 'http_server_requests_total',
    help: 'HTTP requests handled, by route, method and status code',
    labelNames: ['route', 'method', 'status'],
    registers: [registry],
  });

  const duration = new client.Histogram({
    name: 'http_server_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['route', 'method', 'status'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });

  return { logger, registry, requests, duration };
}

module.exports = { createObservability };
