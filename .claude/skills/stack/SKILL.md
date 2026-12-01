---
name: stack
description: Start, stop, deploy or check the whole Agent Portal stack (Node 24, npm ci, Docker/Colima, the six containers and the Vite frontend) with scripts/stack.sh. Use when asked to run, start, bring up, restart, deploy a published version, stop or check the status of the project, the backend, Grafana or the frontend.
---

# Run the Agent Portal stack

Everything goes through `scripts/stack.sh` (also `npm run stack*`). Run it from the repository root.

## Start

1. Backend first, in the foreground. It loads Node 24 through nvm, runs `npm ci` when the lockfile changed, starts Docker (Colima on macOS, 4 CPUs / 4 GiB) if it is down, builds the containers and waits until they are healthy:

   ```bash
   bash scripts/stack.sh up --no-frontend
   ```

   The first build takes a few minutes; use a long timeout (10 min).

2. Frontend, as a **background** command (it is a long-running Vite server):

   ```bash
   bash scripts/stack.sh up
   ```

   It skips the backend work that is already done and `exec`s `npm run dev --workspace=services/frontend`. If port 5173 already answers, it does nothing.

3. Confirm with `bash scripts/stack.sh status`. Give the user these URLs: frontend http://localhost:5173 (must be `localhost`, not `127.0.0.1`), Grafana http://localhost:3000 → Dashboards → Agent Portal.

If the script warns that Docker has less than 4 GiB, tell the user to run `colima stop && colima start --memory 4` (macOS) rather than doing it silently: it restarts every container.

## Deploy a published version

To run the images the CI pipeline published to GHCR instead of building from source:

```bash
bash scripts/stack.sh deploy          # latest (npm run deploy)
bash scripts/stack.sh deploy 2.0.0    # one version for all four Node services (npm run deploy -- 2.0.0)
```

It pulls the four Node service images, runs `docker compose up -d --no-build --wait`, waits for the gateway, Grafana and the collector, and prints the image each service runs. Pin one service with its variable, e.g. `CORE_BUSINESS_VERSION=1.0.2`. A "denied" error on pull means the image does not exist or the package is private: ask the user to make the GHCR packages public or run `docker login ghcr.io`. Never edit `stack.sh` to change the version.

## Verify telemetry (after changes to telemetry, Docker or dependencies)

Run `npm run test:e2e` (about 15 s): it checks that a job's trace crosses the four services, that the retry event is recorded and that the logs carry `trace_id` / `span_id`. To check by hand, send a job:

```bash
curl -s -X POST localhost:3001/api/jobs -H 'content-type: application/json' -H 'x-api-key: dev-key' \
  -H 'x-simulate-scenario: rate_limit' -d '{"jobName":"check","agentType":"summarizer","inputData":"hi"}'
# then, with the returned traceId, after ~10 s:
curl -s "localhost:3000/api/datasources/proxy/uid/tempo/api/traces/<traceId>"
curl -s -G localhost:3000/api/datasources/proxy/uid/loki/loki/api/v1/query_range \
  --data-urlencode 'query={service_name=~".+"} | trace_id="<traceId>"' --data-urlencode since=10m
```

Expect 14 spans from api-gateway, core-business, agent-adapter and external-provider, and log streams with `trace_id` and `span_id` labels.

## Stop

```bash
bash scripts/stack.sh down        # containers (erases telemetry data)
bash scripts/stack.sh down --vm   # also stops Colima on macOS
```

Stop the background frontend task separately.
