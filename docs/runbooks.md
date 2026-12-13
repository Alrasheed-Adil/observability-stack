# Runbooks

Each alert links here. A runbook answers three questions for whoever gets paged: what it means,
how much it matters, and what to check first.

## EndpointDown

**Meaning:** the blackbox exporter's health check against the service has failed for over a minute. Users can't reach it.
**Severity:** critical. The service's own error and latency alerts are inhibited meanwhile, so you get one alert, not five.

1. Is the container running? `docker compose ps <service>`. If it exited, read why: `docker compose logs --tail 100 <service>`.
2. Is it running but unhealthy? Open **Hosts and containers** and look for memory at its limit or a restart loop.
3. Did a deploy just happen? Roll back first, investigate after.

## TargetDown

**Meaning:** Prometheus can't scrape a target's `/metrics`. Either the process is down or the network path is broken.
If it is a stack component (Loki, Tempo, Alloy), you are partly blind until it is back.

1. `docker compose ps` for the target named in the alert.
2. Prometheus → Status → Targets shows the exact scrape error (connection refused, timeout, DNS).

## HighErrorRate

**Meaning:** over 5% of a service's requests returned 5xx for two minutes.
**Severity:** critical: real users are getting errors right now.

1. **Service overview** → *Error rate by service*: is it one service or both? If shop-api *and* payments-api are
   failing, start with payments-api: shop-api returns 502 when a payment fails.
2. *Recent failed traces*: open one. The red span shows where the failure started and how long each hop took.
3. From that span, **Logs for this span** shows the log lines written during that exact request.
4. Recent deploy or config change? Roll back. Upstream dependency failing? Check its status page.

## HighLatency

**Meaning:** p95 latency above 500 ms for five minutes. Most users are fine, but one in twenty waits too long.

1. *Latency percentiles*: is p50 also up (everything is slow) or only p95/p99 (some requests are slow)?
2. Open a slow trace in Tempo and find the longest span: database, downstream service or the service itself?
3. Check **Hosts and containers** for CPU saturation.

## ErrorBudgetBurn

**Meaning:** shop-api is failing fast enough to break its SLO (99.5% success over 30 days).

- **Fast burn (critical):** 14.4× the sustainable rate over the last hour and the last 5 minutes. Left alone,
  the whole month's budget is gone in about two days. Treat it like HighErrorRate.
- **Slow burn (warning):** 6× over 6 hours and the last 30 minutes. Not an emergency, but a steady leak that
  needs a fix this week. Look for one route or one kind of request that keeps failing.

Two windows must agree before it fires, so a short spike doesn't page anyone, and the alert clears soon after a fix.

## CertificateExpiresSoon

**Meaning:** a TLS certificate expires in under 14 days. Nothing is broken yet, but browsers will reject the site when it lapses.

1. If renewal is automated (Let's Encrypt, ACM), find out why it didn't renew: DNS change, rate limit, expired credentials.
2. Renew manually, then confirm on the **Uptime and certificates** dashboard that the days remaining jumped.

## HostDiskWillFillIn24h

**Meaning:** at the rate of the last 6 hours, the disk fills within a day, and it is already over 80% full.

1. `du -sh /var/lib/docker/*` and the log directories: usual suspects are container logs, old images and data volumes.
2. `docker system prune` for unused images, then check retention settings (Prometheus 15 days, Loki 7 days, Tempo 3 days).

## HostHighMemory

**Meaning:** over 90% of host memory in use for 10 minutes. The kernel may start killing processes.

1. **Hosts and containers** → *Container memory*: which container is growing? Steady growth suggests a leak.
2. Set or tighten memory limits in `docker-compose.yml` so one container can't take the whole host down.

## HostHighCpu

**Meaning:** CPU over 90% busy for 15 minutes. Latency usually follows.

1. *Container CPU*: which container? Does it line up with a traffic increase on **Service overview**?

## ContainerRestarting

**Meaning:** a container restarted more than twice in 15 minutes: it is crash-looping.

1. `docker compose logs --tail 200 <name>`: the last lines before each restart usually say why.
2. Out-of-memory kills show up as a restart with memory at its limit just before.
