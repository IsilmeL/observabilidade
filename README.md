# Agent Portal: observability prototype

[![CI](https://github.com/IsilmeL/observabilidade/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/IsilmeL/observabilidade/actions/workflows/ci.yml?query=branch%3Amain)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=IsilmeL_observabilidade&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=IsilmeL_observabilidade)

A small distributed system that runs AI-agent "jobs", fully instrumented with OpenTelemetry: every request can be followed from the browser through four backend services in **traces**, **logs** and **metrics** in Grafana. The services simulate rate limits, timeouts and agent errors, so retries and failures show up in the telemetry.

It is built to run on an **8 GB MacBook (arm64)**, with hard memory limits on every container, and also runs on Linux/WSL2 (x86_64).

## Architecture

```mermaid
flowchart LR
    FE["Frontend<br/>Vite + React<br/>(host, :5173)"]
    GW["api-gateway<br/>:3001"]
    CB["core-business<br/>:3002"]
    AD["agent-adapter<br/>:3003"]
    EP["external-provider<br/>:3004"]
    COL["OpenTelemetry<br/>Collector"]
    LGTM["grafana/otel-lgtm<br/>Grafana · Tempo · Loki · Prometheus<br/>(:3000)"]

    FE -- "fetch + traceparent" --> GW --> CB --> AD --> EP
    FE -. "OTLP/HTTP :4318" .-> COL
    GW & CB & AD & EP -. "OTLP/gRPC :4317" .-> COL
    DOCK["Docker socket<br/>+ machine /proc"]
    COL -- "OTLP/gRPC" --> LGTM
    DOCK -. "container & machine metrics" .-> COL
```

| Service | Role |
|---|---|
| **api-gateway** | API key check, rate limit (20 req/s per key), CORS, forwards to core-business |
| **core-business** | Job orchestration: validates the job, checks credits, calls the adapter, settles credits, keeps the last 50 jobs |
| **agent-adapter** | Anti-corruption layer: translates jobs into the provider's contract and retries once on 429 or 504 |
| **external-provider** | Simulated agent API with random latency and failure scenarios |
| **frontend** | Dashboard for submitting jobs, running a load test and copying trace IDs |

## What it shows

- **Distributed tracing** across five components, browser included. Business steps are spans (`validate-job-and-credits`, `call-external-agent`, `settle-credits`…), with retry events and recorded exceptions.
- **Correlated logs**: every pino log line carries `trace_id` and `span_id`. Grafana links from a span to its logs and back.
- **Business metrics**: jobs by status, tokens by agent type, provider retries, job duration histogram (10 ms – 10 s).
- **Infrastructure metrics**: CPU, memory and network per container against its limit, Node.js heap and event loop, and the machine's capacity.
- **Three provisioned Grafana dashboards**:

  | Dashboard | Use it to |
  |---|---|
  | **Job Inspector** | Inspect one job run from its trace ID: status, duration, credits, attempts, trace, logs |
  | **SRE Overview** | Find where the system is slow, failing or retrying: golden signals, latency per hop, errors, service map |
  | **Infrastructure** | Check resource use per container and for the whole stack against container and machine limits |

Job names and IDs live only in traces and logs. No metric label carries them, so metric cardinality stays bounded.

## Quick start

Requirements: Node.js 24 (`nvm install` reads `.nvmrc`) and Docker with Compose v2. On macOS, give Docker's VM **4 GB** of memory. [RUNBOOK.md](RUNBOOK.md#1-prerequisites-once-per-machine) sets this up with Colima.

One command does everything:

```bash
npm run stack           # Node 24 + npm ci + Docker (starts Colima on macOS) + containers + frontend
```

It runs `scripts/stack.sh`, which you can also call directly. Other commands:

| Command | Does |
|---|---|
| `npm run stack:backend` | Everything except the frontend |
| `npm run stack:status` | Container health, memory per container and the URLs |
| `npm run stack:down` | Stops the containers. `bash scripts/stack.sh down --vm` also stops Colima |

Or step by step:

```bash
nvm install && npm ci                        # once per machine
docker compose up -d --build                 # backend + collector + Grafana
npm run dev --workspace=services/frontend    # frontend on the host
```

In Claude Code, the `stack` skill (`.claude/skills/stack/`) runs the same script and checks the telemetry.

- Frontend: http://localhost:5173. Use `localhost`, not `127.0.0.1` (CORS).
- Grafana: http://localhost:3000 → **Dashboards → Agent Portal**. No login needed.

**[RUNBOOK.md](RUNBOOK.md)** has the full walkthrough: test scenarios, Grafana queries, a five-minute demo script and troubleshooting.

## Test scenarios

Choose a scenario in the frontend or send the `x-simulate-scenario` header:

| Scenario | Result | What you see |
|---|---|---|
| `normal` | 201, COMPLETED | One provider call, 0.25–1.1 s |
| `rate_limit` | 201, COMPLETED | 429 on the first attempt, `retrying_external_agent` event, successful retry |
| `timeout` | 502, FAILED | Two 504 attempts, about 4–6 s |
| `agent_error` | 502, FAILED | Provider 500, exception recorded on `settle-credits` |

## Tech stack

| Layer | Choice |
|---|---|
| Runtime | Node.js 24, TypeScript (strict, ESM, `NodeNext`), npm workspaces |
| Backend | Fastify 5, native `fetch` (Undici) between services |
| Frontend | Vite 8, React 19, OpenTelemetry web SDK (v3) |
| Telemetry | OpenTelemetry JS SDK: http, undici, pino and runtime-node instrumentations; OTLP over gRPC |
| Pipeline | OpenTelemetry Collector (contrib) with `memory_limiter`, `docker_stats`, `host_metrics` |
| Backend for telemetry | `grafana/otel-lgtm`: Grafana, Tempo, Loki, Prometheus |

## Repository layout

```
├── packages/otel-common/     # initTelemetry (loaded with node --import), pino logger, setHttpRoute
├── packages/service-kit/     # createService (Fastify + logger + route naming + /health), startService, readHeader
├── services/
│   ├── api-gateway/          # each service: src/instrumentation.ts, src/app.ts (buildApp), src/index.ts, Dockerfile
│   ├── core-business/
│   ├── agent-adapter/
│   ├── external-provider/
│   └── frontend/             # runs on the host, not in Docker
├── infra/
│   ├── otel-collector-config.yaml
│   └── grafana/              # dashboard provider + dashboard JSON
├── scripts/stack.sh          # one-command start / stop / status (npm run stack)
├── .claude/skills/stack/     # Claude Code skill that drives scripts/stack.sh
├── docker-compose.yml
├── RUNBOOK.md                # how to run, demo and troubleshoot
└── CLAUDE.md                 # project rules (portability, memory limits, OpenTelemetry)
```

## Design notes

- **Telemetry starts before the app.** Each service runs `node --import ./dist/instrumentation.js ./dist/index.js`. With ESM, static imports load before any code runs, so initializing telemetry inside `index.ts` would be too late to instrument Fastify and pino.
- **gRPC for services, HTTP for the browser.** Backend services export OTLP over gRPC to `:4317`. Browsers can't speak gRPC, so the frontend exports to the collector's HTTP receiver on `:4318`, which has CORS enabled.
- **One span per request per service.** The HTTP server span is named after the route (`POST /jobs`) by a small helper. Framework hook and handler spans are left out, so a job is about 14 spans instead of 26.
- **Memory budget.** Every Node.js container has a 256 MiB limit and a 192 MiB V8 heap (they idle at about 50 MiB). The collector has 384 MiB, with its `memory_limiter` at 300 MiB, and `otel-lgtm` has 1.5 GiB. That's about 2.9 GiB in the worst case, which fits in a 4 GiB Docker VM. On the 8 GB MacBook, about a third of the RAM is still free with the stack under load.
- **Portable images.** Every image is multi-arch and no `platform` is pinned, so each machine builds natively (arm64 on the Mac, amd64 on the PC).

## Not for production

This is a local prototype:
- The API key is not checked (any non-empty value works; the frontend sends `dev-key`).
- Grafana allows anonymous admin access.
- The collector runs as root with the Docker socket mounted, which gives it control of Docker.
- Credits and job history live in memory, and `otel-lgtm` keeps no data across restarts.

## Status

Runs on both target platforms:

| Platform | Docker | Result |
|---|---|---|
| Linux/WSL2 (x86_64) | Docker Engine | Developed and tested here |
| MacBook Neo (arm64, 8 GB), macOS 26 | Colima, 4 CPUs / 4 GiB VM | Validated on 2026-11-30. All images build natively for arm64 and every container is healthy. A job's trace crosses all four services (14 spans), and its logs carry `trace_id` and `span_id`. Under a 30-job burst, `lgtm` peaked at about 1.2 GiB, the collector at about 245 MiB with no refused data, and the Mac still had about 36% of its RAM free |

The 1.5 GiB `lgtm` and 384 MiB collector limits were set on the Mac: under that burst `lgtm` went past the earlier 1 GiB limit. The **Infrastructure** dashboard shows the current headroom.
