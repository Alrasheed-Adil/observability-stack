#!/usr/bin/env bash
# End-to-end check of the running stack (docker compose up -d first). Used by CI on every push.
#
# It proves the whole pipeline works, not just that containers started:
#   metrics reach Prometheus, logs reach Loki, traces reach Tempo (one trace spanning both services),
#   logs carry trace ids, Grafana loads its dashboards, and a real failure produces an alert email.
set -euo pipefail

PROM=http://localhost:9090
LOKI=http://localhost:3200
TEMPO=http://localhost:3201
GRAFANA=http://localhost:3000
AM=http://localhost:9093
MAIL=http://localhost:8025
PAYMENTS=http://localhost:3101

pass() { printf '  \033[32m✓\033[0m %s\n' "$1"; }
fail() { printf '  \033[31m✗\033[0m %s\n' "$1"; exit 1; }

# wait_for "<description>" <timeout seconds> <command...>: retries the command every 5s until it succeeds.
wait_for() {
  local what=$1 timeout=$2; shift 2
  local deadline=$((SECONDS + timeout))
  until "$@" >/dev/null 2>&1; do
    ((SECONDS < deadline)) || fail "$what (gave up after ${timeout}s)"
    sleep 5
  done
  pass "$what"
}

# prom_true '<PromQL>': succeeds if the query returns at least one series.
prom_true() { curl -fsS --get "$PROM/api/v1/query" --data-urlencode "query=$1" | jq -e '.data.result | length > 0'; }

loki_has() {
  curl -fsS --get "$LOKI/loki/api/v1/query_range" --data-urlencode "query=$1" --data-urlencode "since=10m" --data-urlencode "limit=5" |
    jq -e '.data.result | length > 0'
}

# A shop-api trace that also contains a payments-api span: context propagated across the HTTP call.
distributed_trace() {
  local id
  for id in $(curl -fsS --get "$TEMPO/api/search" --data-urlencode 'tags=service.name=shop-api' --data-urlencode 'limit=30' | jq -r '.traces[].traceID'); do
    curl -fsS "$TEMPO/api/traces/$id" |
      jq -e '[.batches[].resource.attributes[] | select(.key == "service.name") | .value.stringValue] | (index("shop-api") != null and index("payments-api") != null)' &&
      return 0
  done
  return 1
}

alert_firing() {
  curl -fsS "$AM/api/v2/alerts?active=true" | jq -e --arg name "$1" '[.[] | select(.labels.alertname == $name and .status.state == "active")] | length > 0'
}

alert_email() { curl -fsS "$MAIL/api/v1/messages" | jq -e --arg name "$1" '[.messages[] | select(.Subject | contains($name))] | length > 0'; }

echo "Pipeline"
wait_for "Prometheus is ready" 120 curl -fsS "$PROM/-/ready"
wait_for "all service and stack targets are up" 180 prom_true 'min(up{job=~"services|stack"}) == 1'
wait_for "health probes pass for both services" 120 prom_true 'min(probe_success{service=~"shop-api|payments-api"}) == 1'
wait_for "load generator traffic is visible as RED metrics" 120 prom_true 'service:http_requests:rate5m{service="shop-api"} > 0'
wait_for "recording rules produce the SLO error ratio" 120 prom_true 'slo:sli_error:ratio_rate5m'
wait_for "shop-api logs arrive in Loki" 120 loki_has '{service="shop-api"}'
wait_for "log lines carry trace ids" 60 loki_has '{service="shop-api"} |= "trace_id"'
wait_for "a single trace spans shop-api and payments-api" 120 distributed_trace

echo "Grafana"
wait_for "Grafana is healthy" 60 curl -fsS "$GRAFANA/api/health"
dashboards=$(curl -fsS "$GRAFANA/api/search?tag=observability-stack" | jq length)
[[ $dashboards -eq 3 ]] && pass "3 dashboards provisioned" || fail "expected 3 dashboards, found $dashboards"
GF_AUTH="admin:${GRAFANA_ADMIN_PASSWORD:-admin}"
for ds in prometheus loki; do
  curl -fsS -u "$GF_AUTH" "$GRAFANA/api/datasources/uid/$ds/health" | jq -e '.status == "OK"' >/dev/null &&
    pass "$ds datasource healthy" || fail "$ds datasource unhealthy"
done
# Grafana has no health endpoint for Tempo datasources; call Tempo through Grafana's datasource proxy instead.
curl -fsS -u "$GF_AUTH" "$GRAFANA/api/datasources/proxy/uid/tempo/api/echo" | grep -q echo &&
  pass "tempo datasource reachable from Grafana" || fail "tempo datasource unreachable from Grafana"

echo "Alerting (breaking payments-api on purpose)"
curl -fsS -X POST "$PAYMENTS/chaos" -H 'Content-Type: application/json' -d '{"failureRate": 1}' >/dev/null
pass "payments-api now fails every charge"
trap 'curl -fsS -X POST "$PAYMENTS/chaos" -H "Content-Type: application/json" -d "{\"failureRate\": 0.01}" >/dev/null || true' EXIT
wait_for "HighErrorRate is firing in Alertmanager" 360 alert_firing HighErrorRate
wait_for "the alert email was delivered" 120 alert_email HighErrorRate

echo "All checks passed."
