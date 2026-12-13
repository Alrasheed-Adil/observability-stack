# Observability Stack

[![CI](https://github.com/Alrasheed-Adil/observability-stack/actions/workflows/ci.yml/badge.svg)](https://github.com/Alrasheed-Adil/observability-stack/actions/workflows/ci.yml)
![Grafana](https://img.shields.io/badge/Grafana-11-f46800)
![Prometheus](https://img.shields.io/badge/Prometheus-2.55-e6522c)
![Loki](https://img.shields.io/badge/Loki-3.3-f5a800)
![Tempo](https://img.shields.io/badge/Tempo-2.6-blue)
![OpenTelemetry](https://img.shields.io/badge/OpenTelemetry-traces-425cc7)

A complete, self-hosted monitoring stack (**metrics, logs, traces, uptime, alerts and SLOs**) that starts with one command,
together with two small services that give it real traffic to watch. Break a service on purpose and follow the trail:
the dashboard turns red, an alert email arrives, and one click takes you from an error log line to the exact trace that failed.

It is a clean, generic version of the kind of monitoring I set up and run in production: no company code, hosts or data.

## What you get

| Signal | Tool | What it answers |
|---|---|---|
| Metrics | Prometheus | How many requests, how many fail, how slow (RED method), host and container resources |
| Logs | Loki, collected by Grafana Alloy | What happened, in structured JSON with the trace id on every line |
| Traces | Tempo, via OpenTelemetry | Where the time went in one request, across both services |
| Uptime and TLS | Blackbox exporter | Is it reachable from outside, and when does its certificate expire |
| Alerts | Prometheus rules → Alertmanager → email | Who needs to know, and what to do (every alert links a runbook) |
| SLO | Recording rules + burn-rate alerts | Are we spending the error budget faster than we can afford |

## Architecture

```mermaid
flowchart LR
  LG[loadgen] --> SHOP[shop-api]
  SHOP -->|POST /charge| PAY[payments-api]

  SHOP & PAY -- OTLP traces --> ALLOY[Grafana Alloy]
  SHOP & PAY -. JSON logs on stdout .-> ALLOY
  ALLOY --> TEMPO[(Tempo)]
  ALLOY --> LOKI[(Loki)]

  PROM[(Prometheus)] -- scrape /metrics --> SHOP & PAY
  PROM -- scrape --> EXP[node-exporter<br/>cAdvisor]
  PROM -- probe --> BB[blackbox exporter]
  PROM -- alerts --> AM[Alertmanager] -- email --> MAIL[Mailpit]

  G[Grafana] --> PROM & LOKI & TEMPO
```

- **Alloy** is the single agent: it tails Docker container logs (only containers labelled `observability.logs=true`),
  parses the JSON, and forwards OpenTelemetry traces to Tempo.
- **Prometheus** scrapes the services, the exporters and the stack itself (if Loki dies, you hear about it).
- **Grafana** is fully provisioned from files: datasources, correlations and dashboards. Nothing is clicked together by hand.

## Run it

```bash
docker compose up -d --build
```

| | URL |
|---|---|
| Grafana (dashboards, logs, traces) | http://localhost:3000 (anonymous view; admin / `admin` to edit) |
| Prometheus | http://localhost:9090 |
| Alertmanager | http://localhost:9093 |
| Mailpit (alert emails land here) | http://localhost:8025 |

Give it a minute: the load generator starts traffic straight away and the dashboards fill in.

## Break something

```bash
./scripts/chaos.sh fail 0.3   # 30% of payments fail
./scripts/chaos.sh slow 800   # payments take 800 ms longer
./scripts/chaos.sh down       # stop payments-api
./scripts/chaos.sh reset      # back to normal
```

With `fail 0.3`, within about three minutes:

1. **Service overview** shows the error rate crossing the 5% line for both services (shop-api returns 502 when a payment fails).
2. `HighErrorRate` fires. Alertmanager groups it and sends **one email** per alert and service to Mailpit.
3. The SLO panel shows the burn rate climbing; `ErrorBudgetBurnFast` follows if it continues.
4. In *Errors and warnings*, open a log line and click **Open trace**: Tempo shows the checkout span in shop-api,
   the call to payments-api, and the failing span marked red.

With `down`, `EndpointDown` fires and **inhibits** that service's error-rate alerts: one page for the root cause, not five.

## Dashboards

| Dashboard | Panels |
|---|---|
| **Service overview** (home) | Requests/s, error rate, p95, error budget left, firing alerts · traffic by status · error rate with the alert threshold · p50/p95/p99 · SLO burn rate · error logs · recent failed traces |
| **Uptime and certificates** | Up/down per endpoint · 24h uptime · days until each TLS certificate expires · probe duration |
| **Hosts and containers** | Host CPU, memory, disk · CPU and memory per container · restarts |

The dashboards are **generated from code** (`scripts/build_dashboards.py`), so a change is a short, reviewable diff
rather than hundreds of lines of JSON. CI fails if the committed JSON doesn't match the generator.

## Alerts

| Alert | Fires when | Severity |
|---|---|---|
| EndpointDown | health probe failing for 1 min | critical |
| TargetDown | Prometheus can't scrape a target for 2 min | critical |
| HighErrorRate | > 5% of requests are 5xx for 2 min | critical |
| ErrorBudgetBurnFast | burning the 30-day budget 14.4× too fast (1h and 5m windows) | critical |
| ErrorBudgetBurnSlow | burning it 6× too fast (6h and 30m windows) | warning |
| HighLatency | p95 > 500 ms for 5 min | warning |
| CertificateExpiresSoon | TLS certificate expires in < 14 days | warning |
| HostDiskWillFillIn24h | disk > 80% full and on track to fill within 24h | warning |
| HostHighMemory / HostHighCpu | > 90% for 10 / 15 min | warning |
| ContainerRestarting | > 2 restarts in 15 min | warning |

Every alert has a summary that names the service and the value, and a link to its [runbook](docs/runbooks.md).

**Why burn-rate alerts?** "Error rate > 5%" either pages too often or too late. An SLO of 99.5% over 30 days gives an
error budget of 0.5%. The burn-rate alerts (from the Google SRE workbook) page only when the budget is being spent
fast enough to matter, and require a long and a short window to agree, so a 30-second blip doesn't wake anyone up.

## Tested, not just configured

CI runs on every push:

- **Service unit tests** (Node test runner): routing, RED metrics labelling, error handling, fault injection
- **Alert rule unit tests** (`promtool test rules`): each alert fires when it should, and a normal 1% error rate doesn't page
- **Config validation:** Prometheus, Alertmanager, Alloy, Docker Compose, and dashboards in sync with their generator
- **Full-stack smoke test** (`scripts/smoke-test.sh`), which starts everything and checks that:
  - metrics, logs and traces all arrive
  - one trace contains spans from **both** services (context propagated over HTTP)
  - log lines carry trace ids
  - Grafana has its 3 dashboards and healthy datasources
  - then it **breaks payments-api** and waits for `HighErrorRate` to fire **and the email to arrive**

## Project layout

```
services/          shop-api, payments-api, loadgen (Node.js, OpenTelemetry, pino, prom-client) + tests
alloy/             log and trace collection
prometheus/        scrape config, recording rules, alerts, alert unit tests
alertmanager/      routing, grouping, inhibition, email
loki/ tempo/       storage config
blackbox/          uptime and TLS probes
grafana/           provisioned datasources and generated dashboards
scripts/           dashboard generator, chaos, smoke test
docs/runbooks.md   what to do for each alert
```

## Taking it to production

- Swap Mailpit for real receivers: Slack, PagerDuty or Opsgenie for critical alerts, email for warnings
- Put Grafana behind SSO (Google or GitHub OAuth) and turn off anonymous access
- Move Loki and Tempo storage to S3, and run Alloy on every host sending to a central Loki/Tempo/Prometheus
- Add Prometheus remote write (or Mimir) for long-term metrics and high availability

## License

MIT
