#!/usr/bin/env python3
"""Dashboards as code.

Grafana dashboard JSON is long and hard to review. The dashboards are defined here in a few lines each,
and this script writes grafana/dashboards/*.json. CI runs it with --check and fails if the committed
JSON is out of date, so a dashboard change is always a reviewable diff to this file.

    python3 scripts/build_dashboards.py          # regenerate
    python3 scripts/build_dashboards.py --check  # verify (CI)
"""
import json
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "grafana" / "dashboards"
PROM = {"type": "prometheus", "uid": "prometheus"}
LOKI = {"type": "loki", "uid": "loki"}
TEMPO = {"type": "tempo", "uid": "tempo"}


class Layout:
    """Places panels left to right on Grafana's 24-column grid, wrapping to a new row when full."""

    def __init__(self):
        self.x = self.y = self.row_h = 0
        self.next_id = 1

    def place(self, panel, w, h):
        if self.x + w > 24:
            self.x, self.y, self.row_h = 0, self.y + self.row_h, 0
        panel["gridPos"] = {"x": self.x, "y": self.y, "w": w, "h": h}
        panel["id"] = self.next_id
        self.next_id += 1
        self.x += w
        self.row_h = max(self.row_h, h)
        return panel


def target(expr, legend="", ref="A", ds=PROM, **extra):
    return {"datasource": ds, "expr": expr, "legendFormat": legend, "refId": ref, **extra}


def timeseries(title, targets, unit="short", thresholds=None, description=""):
    return {
        "type": "timeseries",
        "title": title,
        "description": description,
        "datasource": PROM,
        "targets": targets,
        "fieldConfig": {
            "defaults": {
                "unit": unit,
                "custom": {"lineWidth": 2, "fillOpacity": 10, "showPoints": "never"},
                "thresholds": thresholds or {"mode": "absolute", "steps": [{"color": "green", "value": None}]},
            },
            "overrides": [],
        },
        "options": {"legend": {"displayMode": "list", "placement": "bottom"}, "tooltip": {"mode": "multi"}},
    }


def stat(title, expr, unit="short", steps=None, description="", mappings=None, legend=""):
    return {
        "type": "stat",
        "title": title,
        "description": description,
        "datasource": PROM,
        "targets": [target(expr, legend)],
        "fieldConfig": {
            "defaults": {
                "unit": unit,
                "mappings": mappings or [],
                "thresholds": {"mode": "absolute", "steps": steps or [{"color": "green", "value": None}]},
            },
            "overrides": [],
        },
        "options": {"colorMode": "background", "graphMode": "area", "reduceOptions": {"calcs": ["lastNotNull"]}},
    }


def steps(*pairs):
    """steps(("green", None), ("red", 0.05)) -> Grafana threshold steps."""
    return [{"color": c, "value": v} for c, v in pairs]


def dashboard(uid, title, description, panels, templating=None, links=None):
    return {
        "uid": uid,
        "title": title,
        "description": description,
        "tags": ["observability-stack"],
        "timezone": "browser",
        "schemaVersion": 39,
        "version": 1,
        "editable": False,
        "refresh": "10s",
        "time": {"from": "now-30m", "to": "now"},
        "templating": {"list": templating or []},
        "links": links or [],
        "panels": panels,
    }


SERVICE_VAR = {
    "name": "service",
    "label": "Service",
    "type": "query",
    "datasource": PROM,
    "query": {"query": "label_values(http_server_requests_total, service)", "refId": "service"},
    "refresh": 2,
    "includeAll": True,
    "multi": True,
    "current": {"text": "All", "value": "$__all"},
}

NAV = [{"type": "dashboards", "tags": ["observability-stack"], "asDropdown": True, "title": "Dashboards"}]


def service_overview():
    L = Layout()
    sel = 'service=~"$service"'
    panels = [
        L.place(stat("Requests / s", f"sum(service:http_requests:rate5m{{{sel}}})", "reqps"), 5, 4),
        L.place(
            stat(
                "Error rate",
                f'sum(rate(http_server_requests_total{{{sel},status=~"5.."}}[5m])) / sum(rate(http_server_requests_total{{{sel}}}[5m]))',
                "percentunit",
                steps(("green", None), ("orange", 0.01), ("red", 0.05)),
                "Share of requests answered with a 5xx, last 5 minutes",
            ),
            5,
            4,
        ),
        L.place(
            stat(
                "p95 latency",
                f"histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket{{{sel}}}[5m])))",
                "s",
                steps(("green", None), ("orange", 0.3), ("red", 0.5)),
            ),
            5,
            4,
        ),
        L.place(
            stat(
                "shop-api error budget left (30d)",
                "slo:error_budget:remaining_ratio",
                "percentunit",
                steps(("red", None), ("orange", 0.25), ("green", 0.5)),
                "SLO: 99.5% of shop-api requests succeed over 30 days. 100% = no budget spent.",
            ),
            5,
            4,
        ),
        L.place(
            stat(
                "Firing alerts",
                'count(ALERTS{alertstate="firing"}) or vector(0)',
                "none",
                steps(("green", None), ("red", 1)),
            ),
            4,
            4,
        ),
        L.place(
            timeseries(
                "Requests / s by status",
                [target(f"sum by (service, status) (rate(http_server_requests_total{{{sel}}}[1m]))", "{{service}} {{status}}")],
                "reqps",
            ),
            12,
            8,
        ),
        L.place(
            timeseries(
                "Error rate by service",
                [target(f"service:http_errors:ratio_rate5m{{{sel}}}", "{{service}}")],
                "percentunit",
                {"mode": "absolute", "steps": steps(("green", None), ("red", 0.05))},
                "The HighErrorRate alert fires above the red line (5%) for 2 minutes",
            ),
            12,
            8,
        ),
        L.place(
            timeseries(
                "Latency percentiles",
                [
                    target(
                        f"histogram_quantile({q}, sum by (service, le) (rate(http_server_request_duration_seconds_bucket{{{sel}}}[5m])))",
                        f"{{{{service}}}} p{int(q * 100)}",
                        ref,
                    )
                    for q, ref in [(0.5, "A"), (0.95, "B"), (0.99, "C")]
                ],
                "s",
            ),
            12,
            8,
        ),
        L.place(
            timeseries(
                "SLO burn rate (shop-api)",
                [
                    target("slo:sli_error:ratio_rate1h / 0.005", "1h window", "A"),
                    target("slo:sli_error:ratio_rate6h / 0.005", "6h window", "B"),
                ],
                "x",
                {"mode": "absolute", "steps": steps(("green", None), ("orange", 6), ("red", 14.4))},
                "1 = spending the budget exactly on schedule. Fast-burn alert at 14.4x, slow-burn at 6x.",
            ),
            12,
            8,
        ),
        L.place(
            {
                "type": "logs",
                "title": "Errors and warnings (click a line to open its trace)",
                "datasource": LOKI,
                "targets": [target('{service=~"$service", level=~"error|warn"}', ds=LOKI)],
                "options": {"showTime": True, "wrapLogMessage": True, "sortOrder": "Descending", "enableLogDetails": True},
            },
            14,
            10,
        ),
        L.place(
            {
                "type": "table",
                "title": "Recent failed traces",
                "datasource": TEMPO,
                "targets": [
                    {
                        "datasource": TEMPO,
                        "refId": "A",
                        "queryType": "traceql",
                        "query": "{ status = error }",
                        "limit": 20,
                        "tableType": "traces",
                    }
                ],
            },
            10,
            10,
        ),
    ]
    return dashboard(
        "service-overview",
        "Service overview",
        "RED metrics, SLO and error budget, error logs and failed traces for the demo services",
        panels,
        [SERVICE_VAR],
        NAV,
    )


def uptime():
    L = Layout()
    up_mapping = [{"type": "value", "options": {"0": {"text": "DOWN", "color": "red"}, "1": {"text": "UP", "color": "green"}}}]
    panels = [
        L.place(
            stat(
                "Endpoint status",
                "probe_success",
                "none",
                steps(("red", None), ("green", 1)),
                "Health checks from the blackbox exporter, every 15 seconds",
                up_mapping,
                "{{instance}}",
            ),
            24,
            5,
        ),
        L.place(
            stat(
                "Uptime, last 24 hours",
                "avg_over_time(probe_success[24h])",
                "percentunit",
                steps(("red", None), ("orange", 0.99), ("green", 0.999)),
                legend="{{instance}}",
            ),
            12,
            6,
        ),
        L.place(
            stat(
                "Days until TLS certificate expires",
                "(probe_ssl_earliest_cert_expiry - time()) / 86400",
                "d",
                steps(("red", None), ("orange", 7), ("green", 14)),
                "CertificateExpiresSoon fires under 14 days",
                legend="{{instance}}",
            ),
            12,
            6,
        ),
        L.place(
            timeseries("Probe duration", [target("probe_duration_seconds", "{{instance}}")], "s"),
            24,
            8,
        ),
    ]
    return dashboard("uptime", "Uptime and certificates", "External health checks and TLS certificate expiry", panels, links=NAV)


def resources():
    L = Layout()
    panels = [
        L.place(
            timeseries("Host CPU busy", [target('1 - avg(rate(node_cpu_seconds_total{mode="idle"}[2m]))', "cpu")], "percentunit"),
            8,
            8,
        ),
        L.place(
            timeseries(
                "Host memory used",
                [target("1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes", "memory")],
                "percentunit",
            ),
            8,
            8,
        ),
        L.place(
            timeseries(
                "Disk used",
                [
                    target(
                        '1 - node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay"}',
                        "{{mountpoint}}",
                    )
                ],
                "percentunit",
            ),
            8,
            8,
        ),
        L.place(
            timeseries(
                "Container CPU (cores)",
                [target('sum by (name) (rate(container_cpu_usage_seconds_total{name!=""}[2m]))', "{{name}}")],
                "short",
            ),
            12,
            9,
        ),
        L.place(
            timeseries(
                "Container memory",
                [target('sum by (name) (container_memory_working_set_bytes{name!=""})', "{{name}}")],
                "bytes",
            ),
            12,
            9,
        ),
        L.place(
            timeseries(
                "Container restarts (1h)",
                [target('changes(container_start_time_seconds{name!=""}[1h])', "{{name}}")],
                "none",
            ),
            24,
            7,
        ),
    ]
    return dashboard("resources", "Hosts and containers", "CPU, memory and disk for the host and every container", panels, links=NAV)


DASHBOARDS = {"service-overview.json": service_overview, "uptime.json": uptime, "resources.json": resources}


def main():
    check = "--check" in sys.argv
    stale = []
    OUT.mkdir(parents=True, exist_ok=True)
    for name, build in DASHBOARDS.items():
        content = json.dumps(build(), indent=2) + "\n"
        path = OUT / name
        if check:
            if not path.exists() or path.read_text(encoding="utf-8") != content:
                stale.append(name)
        else:
            path.write_text(content, encoding="utf-8")
            print(f"wrote {path.relative_to(OUT.parent.parent)}")
    if stale:
        print(f"Out of date: {', '.join(stale)}. Run: python3 scripts/build_dashboards.py", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
