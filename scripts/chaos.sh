#!/usr/bin/env bash
# Break things on purpose and watch the stack notice.
#
#   ./scripts/chaos.sh fail 0.3    # 30% of payments fail      -> HighErrorRate, error-budget burn alerts
#   ./scripts/chaos.sh slow 800    # add 800 ms to payments    -> HighLatency
#   ./scripts/chaos.sh down        # stop payments-api         -> EndpointDown, TargetDown
#   ./scripts/chaos.sh reset       # back to normal (1% failures, no extra latency, service running)
set -euo pipefail
PAYMENTS=${PAYMENTS_URL:-http://localhost:3101}

set_chaos() { curl -fsS -X POST "$PAYMENTS/chaos" -H 'Content-Type: application/json' -d "$1"; echo; }

case "${1:-}" in
  fail) set_chaos "{\"failureRate\": ${2:-0.3}}" ;;
  slow) set_chaos "{\"extraLatencyMs\": ${2:-800}}" ;;
  down) docker compose stop payments-api ;;
  reset)
    docker compose start payments-api >/dev/null
    sleep 3
    set_chaos '{"failureRate": 0.01, "extraLatencyMs": 0}'
    ;;
  *)
    sed -n '2,8p' "$0"
    exit 1
    ;;
esac
echo "Watch it in Grafana: http://localhost:3000 · alerts: http://localhost:9093 · alert emails: http://localhost:8025"
