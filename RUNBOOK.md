# Agent Portal: running and visualizing the prototype

Step by step: start the stack, open the frontend, generate traffic, and follow it through traces, logs and metrics in Grafana. Works on the MacBook Neo (arm64, validated with Colima) and on Linux/WSL2 (x86_64).

**Short version:** after the one-time setup in step 1, run `npm run stack` and open http://localhost:5173.

## What runs where

| Component | Runs in | URL / port |
|---|---|---|
| Frontend (Vite + React) | Host | http://localhost:5173 |
| api-gateway | Docker | http://localhost:3001 |
| core-business, agent-adapter, external-provider | Docker (internal only) | 3002, 3003, 3004 |
| OpenTelemetry Collector | Docker | 4317 (gRPC), 4318 (HTTP), 13133 (health) |
| Grafana + Tempo + Loki + Prometheus (`otel-lgtm`) | Docker | http://localhost:3000 |
| Grafana dashboards: Job Inspector, SRE Overview, Infrastructure | Loaded from `infra/grafana/` | http://localhost:3000 → Dashboards → Agent Portal |

Request path: `frontend → api-gateway → core-business → agent-adapter → external-provider`. Every service sends traces, logs and metrics to the collector, which forwards them to `otel-lgtm`.

---

## 1. Prerequisites (once per machine)

**Node.js 24** through [nvm](https://github.com/nvm-sh/nvm). The version is pinned in `.nvmrc`.

**Docker** with Compose v2:
- **macOS:** Colima (recommended, and what the MacBook setup was validated with), OrbStack or Docker Desktop. Give the Docker VM **4 GB of memory**. The containers are capped at about 2.9 GB in total, and the VM needs some on top.
- **WSL2:** Docker Engine installed inside the Ubuntu distro, with your user in the `docker` group.

### macOS with Homebrew

```bash
brew install nvm colima docker docker-compose docker-buildx
```

nvm from Homebrew needs two extra steps. Create its folder, then add these lines to `~/.zshrc` and open a new terminal:

```bash
mkdir -p ~/.nvm
```

```bash
export NVM_DIR="$HOME/.nvm"
[ -s "/opt/homebrew/opt/nvm/nvm.sh" ] && \. "/opt/homebrew/opt/nvm/nvm.sh"
```

Let Docker find the Compose and Buildx plugins installed by Homebrew. If `~/.docker/config.json` already exists, add only the `cliPluginsExtraDirs` key:

```bash
mkdir -p ~/.docker
printf '{\n  "cliPluginsExtraDirs": ["/opt/homebrew/lib/docker/cli-plugins"]\n}\n' > ~/.docker/config.json
```

You don't need to create the Colima VM by hand: `npm run stack` (step 3) creates it with 4 CPUs, 4 GiB of memory and a 40 GiB disk. To create it yourself:

```bash
colima start --cpu 4 --memory 4 --disk 40 --vm-type vz --mount-type virtiofs
```

Colima doesn't start on its own after a reboot. `npm run stack` starts it, or run `brew services start colima` to start it at login. To resize an existing VM: `colima stop && colima start --memory 4`.

### Check

```bash
node --version            # v24.x
docker compose version    # v2 or later
docker info --format '{{.MemTotal}}'   # about 4 GB (a 4 GiB VM reports ~4.09e9)
```

## 2. First-time setup

Get the code (the repository is private; either command works once you're logged in to GitHub):

```bash
gh repo clone IsilmeL/observabilidade        # with the GitHub CLI
# or: git clone git@github.com:IsilmeL/observabilidade.git
cd observabilidade
```

From the repository root:

```bash
nvm install               # installs and selects Node 24 from .nvmrc
npm ci                    # installs all workspaces (the frontend runs on the host)
```

Run `npm ci` separately on each machine. Never copy `node_modules` between the Mac and the PC: native packages differ per platform.

## 3. Start the backend

### One command (steps 3 and 4)

```bash
npm run stack
```

`scripts/stack.sh up` does, in order:
1. Loads Node 24 through nvm if needed.
2. Runs `npm ci` when `node_modules` is missing or older than `package-lock.json`.
3. Starts Docker if it's down: on macOS it starts or creates the Colima VM (`COLIMA_CPU`, `COLIMA_MEMORY` and `COLIMA_DISK` override 4 / 4 / 40). It warns if Docker has less than 4 GiB.
4. Runs `docker compose up -d --build --wait` and checks the gateway, Grafana and the collector.
5. Starts the frontend in the foreground. Ctrl+C stops only the frontend. It skips this if port 5173 already answers.

Use `npm run stack:backend` to skip the frontend, and `npm run stack:status` to see container health, memory per container and which URLs answer. The script works on macOS and Linux/WSL2. On WSL2, start Docker yourself first.

### Step by step

```bash
docker compose up -d --build
```

The first build takes a few minutes. Then wait until everything is healthy:

```bash
docker compose ps
```

All four Node services and `lgtm` should show `(healthy)`. The collector has no healthcheck. Grafana can take 30–60 s on a cold start. Quick checks:

```bash
curl -s localhost:3001/health        # {"status":"ok"}
curl -s localhost:3000/api/health    # Grafana is up
curl -s localhost:13133              # collector is up
```

### Run a published version (deploy)

On every merge to `main` that bumps a service's version, the CI pipeline publishes that service's image to GHCR for `linux/amd64` and `linux/arm64` (`ghcr.io/isilmel/observabilidade-<service>:<version>`, plus `:latest` and `:sha-<commit>`). To run published images instead of building from source:

```bash
npm run deploy                 # latest published version of every Node service
npm run deploy -- 2.0.0        # that version of every Node service
CORE_BUSINESS_VERSION=1.0.2 npm run deploy -- 1.0.1   # pin one service to another version
```

`scripts/stack.sh deploy [version]` starts Docker if needed, pulls the four Node service images (`docker compose pull`), starts the stack with `docker compose up -d --no-build --wait`, waits for the gateway, Grafana and the collector, and prints the image each service runs. `npm run stack:status` also shows the image tag of every container. `lgtm` and the collector use the same pinned images as always.

The packages must be public on GitHub (Packages → package settings → visibility), or run `docker login ghcr.io` first. `npm run stack` still builds from the local source; it tags those local builds with the same names (`:latest` unless a version variable is set).

### Run the tests

```bash
npm run lint && npm run typecheck   # Biome and tsc --noEmit (typecheck builds packages/ first)
npm test                            # unit tests (Vitest), no stack needed
npm run test:coverage               # the same, with coverage in coverage/ (text and lcov)
npm run test:e2e                    # e2e tests: needs npm run stack:backend running
```

The e2e suite talks to the gateway on `http://localhost:3001` and to Grafana on `http://localhost:3000` (`GATEWAY_URL` and `GRAFANA_URL` override them). It resets the credits, runs each scenario, and checks that the trace crosses the four services and that the logs carry `trace_id` and `span_id`. It takes about 15 s.

## 4. Start the frontend

In a second terminal, from the repository root:

```bash
npm run dev --workspace=services/frontend
```

Open **http://localhost:5173**. Use `localhost`, not `127.0.0.1`: the gateway and collector CORS rules only allow `http://localhost:5173`. On WSL2, open it from the Windows browser.

## 5. Generate traffic

### From the dashboard

1. **Submit a job:** choose an agent type and a test scenario, then click **Submit job**. The result panel shows the HTTP status, the job status, the credits consumed and the trace ID.
2. **Load test (10 mixed jobs):** sends 5 normal, 2 `rate_limit`, 1 `timeout` and 2 `agent_error` jobs in parallel. Expect **7 × HTTP 201 and 3 × HTTP 502**. Run it 2–3 times to fill the metric graphs.
3. **Recent jobs:** refreshes every 5 s. Click a trace ID to copy it, then paste it into Grafana (step 6). Hover over a failed row to see its error.
4. **Reset credits:** each job costs 12–85 credits, and jobs need at least 50, so the 1000 starting credits last about 15–25 jobs. When jobs start failing with HTTP 422, click **Reset credits**.

### What each scenario does

| Scenario | Response | What happens |
|---|---|---|
| `normal` | 201, COMPLETED | Provider answers in 0.25–1.1 s |
| `rate_limit` | 201, COMPLETED | Provider returns 429 on the first attempt. The adapter records `retrying_external_agent`, waits 200 ms and the retry succeeds |
| `timeout` | 502, FAILED | Provider waits 1.8 s and returns 504 on both attempts. The job takes about 4–6 s |
| `agent_error` | 502, FAILED | Provider returns 500. No retry. The exception is recorded on `settle-credits` |

### From the terminal (optional)

```bash
curl -s -X POST localhost:3001/api/jobs \
  -H 'content-type: application/json' -H 'x-api-key: dev-key' \
  -H 'x-simulate-scenario: rate_limit' \
  -d '{"jobName":"cli test","agentType":"summarizer","inputData":"hello"}'
```

Leave out the `x-simulate-scenario` header for a normal job. Without `x-api-key`, the gateway returns 401.

## 6. Explore in Grafana

Open **http://localhost:3000**. It opens without login. If it ever asks, use `admin` / `admin`. Go to **Explore** from the menu, then choose a data source at the top.

### 6.1 Traces (Tempo)

**Find one job:** choose **Tempo**, open the **TraceQL** tab and paste a trace ID copied from the dashboard.

A job's trace shows one span tree:

```
agent-portal-frontend   fetch span                    (only for jobs sent from the dashboard)
└─ api-gateway          POST /api/jobs
   └─ POST                                            (call to core-business)
      └─ core-business  POST /jobs
         ├─ validate-job-and-credits
         ├─ prepare-agent-context
         │  └─ POST                                   (call to agent-adapter)
         │     └─ agent-adapter  POST /execute
         │        ├─ translate-agent-payload
         │        └─ call-external-agent              (retrying_external_agent event)
         │           └─ POST → external-provider  POST /v1/agent/run   (once per attempt)
         └─ settle-credits                            (exception, on failed jobs)
```

What to point out:
- **`rate_limit`:** `call-external-agent` has the `retrying_external_agent` event, and there are two calls to the provider, the first one marked as an error (429).
- **`agent_error` / `timeout`:** the error status runs up the whole chain, and `settle-credits` holds the recorded exception with its message.

**Useful TraceQL searches:**

| Query | Shows |
|---|---|
| `{ event:name = "retrying_external_agent" }` | Jobs that needed a retry |
| `{ status = error && name = "settle-credits" }` | Failed jobs |
| `{ span.job.agent_type = "code-reviewer" }` | Jobs of one agent type |
| `{ resource.service.name = "agent-portal-frontend" }` | Traces that started in the browser |

**Service graph:** in Tempo, the **Service Graph** tab draws the services and the request and error rates between them.

### 6.2 Logs (Loki)

**From a trace:** in the trace view, open a span and click **Logs for this span**. It opens Loki filtered by that service and trace ID.

**From Loki:** choose **Loki** in Explore and use these queries:

| Query | Shows |
|---|---|
| `{service_name=~".+"} \| trace_id="<trace id>"` | Every log of one job, across all services |
| `{service_name=~".+"} \| detected_level="error"` | All error logs |
| `{service_name="agent-adapter"} \|= "retrying"` | Retry decisions |

Each log record has `trace_id` and `span_id`. Expand a log line and click **Trace: …** to jump back to Tempo.

### 6.3 Metrics (Prometheus)

Choose **Prometheus** in Explore and switch to **Code** mode.

| Question | PromQL |
|---|---|
| Jobs by final status | `sum by (status) (increase(agent_jobs_total[15m]))` |
| Tokens consumed per agent type | `sum by (agent_type) (increase(agent_tokens_consumed_total[15m]))` |
| Provider retries by status code | `sum by (status_code) (increase(agent_provider_retries_total[15m]))` |
| p95 job duration per agent type | `histogram_quantile(0.95, sum by (le, agent_type) (rate(agent_job_duration_milliseconds_bucket[5m])))` |
| Job failure ratio | `sum(rate(agent_jobs_total{status="FAILED"}[5m])) / sum(rate(agent_jobs_total[5m]))` |
| Requests between services | `sum by (client, server) (increase(traces_service_graph_request_total[15m]))` |

The duration histogram has buckets from 10 ms to 10 s.

### 6.4 Dashboards

Three dashboards load automatically when `lgtm` starts. Open **Dashboards → Agent Portal** in Grafana. Each has a link to the other in its top-right corner.

**Agent Portal · Job Inspector:** everything about one job run.

1. Paste a trace ID into the **Trace ID** box at the top. Or scroll to **Recent jobs** at the bottom and click a trace ID; it reopens the dashboard on that job.
2. The top row shows the job's name, agent type, final status, end-to-end duration, credits consumed, tokens used, provider attempts (2 means the adapter retried) and the number of spans in error.
3. Below it you'll find:
   - the full trace;
   - **Where the time went**: every span, slowest first;
   - **Fleet baseline**: p50, p95 and p99 job duration per agent type over the last hour, to compare this job against;
   - all of the job's logs from every service, oldest first.

Everything in it comes from the job's trace and logs. **Metrics never identify a job:** no metric label holds a job name or ID. Metric labels are limited to `agent_type`, `status`, `status_code` and HTTP fields. Job name and ID exist only on spans (`settle-credits`, `prepare-agent-context`) and in logs.

**Agent Portal · SRE Overview:** where the system is slow, failing or retrying. It refreshes every 10 s and can be filtered by **Service** and **Agent type**.

| Section | Answers |
|---|---|
| Golden signals | Jobs per minute, failure ratio, p95 job duration, retries per minute, retry ratio, gateway 5xx ratio. Thresholds turn orange and red |
| Latency | p95 by service; slowest operations, including internal spans like `call-external-agent`; p95 for each caller → callee hop; a heatmap of job durations. If dots appear on the latency graph, they are exemplars: click one to open that trace |
| Errors, retries and attempts | Provider responses for every attempt (200 / 429 / 500 / 504); retries by trigger; error ratio by service; jobs by status; gateway responses by code (401 / 422 / 429 / 502); tokens per minute |
| Service map | The live graph of services, with request rate, latency and errors on each edge |
| Drill down | Slowest jobs (> 1 s) and failed jobs, both linking to the Job Inspector, and the latest error logs |

**Investigating an incident:**
1. Spot the symptom in the golden signals.
2. Find the hop in the Latency or Errors section. Errors usually start at the lowest service in the chain that shows them.
3. Click a job in **Drill down** to open it in the Job Inspector, then read its trace and logs.

**Agent Portal · Infrastructure:** resource use against the limits that matter on the MacBook. It refreshes every 10 s.

- **Machine RAM (GiB)** box at the top: the physical computer's RAM, 8 by default for the MacBook Neo. Change it when budgeting for another machine.
- **Stack vs. machine limits:** the machine's CPUs and memory, and how much of the machine's memory is in use. Also the stack's current memory and the sum of its container limits (about 2.9 GiB). **Stack limits / Machine RAM** is the worst case if every container reached its limit; keep it in the green.
- **Per container:** memory used against each container's limit (100% means the container is killed), memory and CPU per container over time, and network traffic. Filter with **Container**.
- **Node.js runtime:** V8 heap used against its limit, event-loop delay and utilization, and GC time per service. Filter with **Node service**.
- **Machine:** CPU utilization, memory by state and load average against the CPU count.

"Machine" means the Linux machine that runs the containers. On macOS that's Docker's VM, so its memory is the size you set in Docker Desktop, OrbStack or Colima, not the Mac's full 8 GB. On Windows it's the WSL2 VM.

The dashboard JSON lives in `infra/grafana/dashboards/`. Grafana reloads it every 10 s, so edits to the files show up without a restart. Changes made in the Grafana UI are lost on `docker compose down`; to keep one, export the dashboard as JSON from Grafana's export menu and replace the file.

## 7. Five-minute demo script

1. Open the frontend and run the **load test** two or three times.
2. **SRE Overview:** show the golden signals, the retry ratio, provider responses per attempt (the 429s and 504s) and the slowest operations. End the tour on the service map.
3. **Job Inspector:** click a slow job in **Drill down**. Show its trace, the `retrying_external_agent` event, **Where the time went** and its logs from all four services.
4. **Tempo:** from the frontend's history table, copy the trace ID of a `rate_limit` job. Paste it into Explore → Tempo and walk the span tree from the browser to the provider.
5. **Loki:** open an `agent_error` job's trace, click **Logs for this span** on `settle-credits`, and show the JSON logs sharing one `trace_id`.

## 8. Stop and reset

```bash
# Frontend: Ctrl+C in its terminal
npm run stack:down         # = docker compose down: stops and removes the containers
bash scripts/stack.sh down --vm   # macOS: also stops Colima and frees its 4 GiB
```

`otel-lgtm` keeps no data between runs: `docker compose down` erases all traces, logs and metrics. Credits and job history live in memory, so they also reset when the services restart. To restart without rebuilding, use `docker compose up -d`.

## 9. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| The dashboard shows "Network error" or CORS errors | Open `http://localhost:5173`, not `127.0.0.1`. Check that `docker compose ps` shows api-gateway as healthy |
| Every job fails with HTTP 422 | Credits ran out. Click **Reset credits** |
| HTTP 429 from the gateway | More than 20 requests per second with the same API key. Wait a second |
| `Port 5173 is in use` | Another Vite server is running. Stop it, because the port must be 5173 for CORS |
| No `agent-portal-frontend` spans in Tempo | In the browser's DevTools → Network, the request to `:3001` should carry a `traceparent` header. Hard-reload the page |
| `rate()` or `increase()` shows 0 right after a restart | Prometheus needs two samples of a counter, so the first event after a restart doesn't show up. Run the load test again |
| Old and new histogram buckets mixed | Series from containers that ran before a restart. They age out of 5-minute queries within minutes |
| `lgtm` restarts on the Mac | Probably out of memory. Check with `npm run stack:status`. On the MacBook, `lgtm` sits around 1.0–1.2 GiB of its 1.5 GiB under traffic. `docker compose restart lgtm` frees it, but erases its data |
| `stack.sh` warns that Docker has less than 4 GiB | The VM is too small for the stack's limits (about 2.9 GiB). Colima: `colima stop && colima start --memory 4`. Docker Desktop / OrbStack: raise the memory in their settings |
| `docker: unknown command: compose` on macOS | Docker can't find the Homebrew plugins. Add `cliPluginsExtraDirs` to `~/.docker/config.json` (step 1) |
| `command not found: node` in a new terminal | nvm isn't loaded by `~/.zshrc`. Add the two nvm lines from step 1. `npm run stack` loads nvm by itself, but `npm` must already work |
| The collector logs `memory usage is above soft limit` / refuses data | Its `memory_limiter` (300 MiB) is protecting the 384 MiB container. Telemetry sent while it's over the limit is dropped. Lower the traffic, or raise both values together in `docker-compose.yml` and `infra/otel-collector-config.yaml` |
| The Agent Portal dashboards are missing | `docker compose up -d lgtm` mounts them on start. Check `docker compose logs lgtm` for provisioning errors |
| Job Inspector shows "No data" | Check the Trace ID box. The time range must include the job; widen it to 3 h if the job is older |
| SRE Overview panels are empty | They need traffic in the selected range. Run the load test a few times |
| Infrastructure: no container panels | The collector reads `/var/run/docker.sock`. Check `docker compose logs otel-collector` for `docker_stats` errors. The socket must exist inside the machine running Docker (true for Docker Desktop, OrbStack, Colima and Docker Engine) |
| Infrastructure: no Node.js runtime panels | The services must be rebuilt after updating: `docker compose up -d --build` |
| Docker won't start on WSL2 after a crash (`panic: assertion failed` in `journalctl -u docker`) | An abrupt WSL shutdown corrupted Docker's build cache database. Move it aside: `sudo systemctl stop docker docker.socket && sudo mv /var/lib/docker/buildkit /var/lib/docker/buildkit.broken && sudo systemctl start docker`. Only the build cache is lost |
| A service is `unhealthy` | `docker compose logs <service>` |
| Collector problems | `docker compose logs otel-collector`: look for `warn` or `error` lines |
