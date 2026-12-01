# Verificação da versão 1.0.0 antes da tag

- **Data:** 01/12/2026, cerca de 17:39 (UTC−3)
- **Commit verificado:** `41903e5` (`Release 1.0.0`), o mesmo apontado pela tag `v1.0.0`
- **Ambiente:** Linux/WSL2 (x86_64), Docker Engine 29.10.1, Node.js 24.22.3

> Esta verificação foi feita **apenas no WSL2**. A execução no MacBook Neo (arm64, 8 GB), alvo obrigatório do CLAUDE.md, foi validada em 30/11/2026 sobre o mesmo código. O registro está na seção *Status* do README. A versão 1.0.0 mudou apenas os campos `version` dos `package.json` em relação àquele código.

## 1. Build e verificação de tipos

```bash
npm version 1.0.0 --workspaces --no-git-tag-version   # package-lock.json mudou só nos 6 campos version
npm ci
npm run typecheck   # tsc --noEmit em todos os workspaces: exit 0
npm run build       # exit 0
```

## 2. Subida da stack

```bash
npm run stack:backend   # scripts/stack.sh up --no-frontend → docker compose up -d --build --wait
```

| Container | Estado | Memória (uso / limite) |
|---|---|---|
| api-gateway | healthy | 53,8 MiB / 256 MiB |
| core-business | healthy | 54,3 MiB / 256 MiB |
| agent-adapter | healthy | 51,7 MiB / 256 MiB |
| external-provider | healthy | 50,4 MiB / 256 MiB |
| otel-collector | up (health check em :13133 respondeu) | 97,8 MiB / 384 MiB |
| lgtm | healthy | 1,03 GiB / 1,5 GiB |

## 3. Um job por cenário

```bash
curl -s -X POST localhost:3001/api/jobs \
  -H 'content-type: application/json' -H 'x-api-key: dev-key' \
  -H 'x-simulate-scenario: <cenário>' \
  -d '{"jobName":"v1.0.0 check <cenário>","agentType":"summarizer","inputData":"hello"}'
# o cenário normal foi enviado sem o header x-simulate-scenario
```

| Cenário | HTTP | Status | Créditos | Tempo total | traceId | Esperado (README) |
|---|---|---|---|---|---|---|
| normal | **201** | COMPLETED | 48 | 1,20 s | `24db4345c9ce04c48c781cc2b268f7ef` | 201, COMPLETED ✔ |
| rate_limit | **201** | COMPLETED | 47 | 1,61 s | `18e539d8d5931ae79799d4b502cf7e81` | 201, COMPLETED ✔ |
| timeout | **502** | FAILED (`External provider failed with status 504`) | 0 | 5,61 s | `e86ac3290ec7e9e6f317262bf1aa1c18` | 502, FAILED, ~4–6 s ✔ |
| agent_error | **502** | FAILED (`External provider failed with status 500`) | 0 | 0,88 s | `094d256815808541a51079738939c073` | 502, FAILED ✔ |
| sem `x-api-key` | **401** | — | — | — | — | 401 ✔ |

## 4. Trace distribuído (Tempo, via API HTTP do Grafana)

```bash
curl -s localhost:3000/api/datasources/proxy/uid/tempo/api/traces/24db4345c9ce04c48c781cc2b268f7ef
```

Job **normal**: 12 spans nos quatro serviços.

| Serviço | Spans | Nomes |
|---|---|---|
| api-gateway | 2 | `POST /api/jobs`, `POST` (chamada ao core-business) |
| core-business | 5 | `POST /jobs`, `validate-job-and-credits`, `prepare-agent-context`, `POST` (chamada ao adapter), `settle-credits` |
| agent-adapter | 4 | `POST /execute`, `translate-agent-payload`, `call-external-agent`, `POST` (chamada ao provedor) |
| external-provider | 1 | `POST /v1/agent/run` |

Job **rate_limit** (`18e539d8…`): 14 spans. O agent-adapter fez duas chamadas ao provedor (2 spans `POST /v1/agent/run` no external-provider), e o span `call-external-agent` tem o evento **`retrying_external_agent`**.

## 5. Logs correlacionados (Loki, via API HTTP do Grafana)

```bash
curl -s -G localhost:3000/api/datasources/proxy/uid/loki/loki/api/v1/query_range \
  --data-urlencode 'query={service_name="core-business"} | trace_id="24db4345c9ce04c48c781cc2b268f7ef"' \
  --data-urlencode start=<agora − 15 min> --data-urlencode end=<agora>
```

Foram encontradas 3 linhas de log do `core-business` para o trace: `incoming request`, `job completed` e `request completed`. Todas trazem `trace_id` e `span_id`. Exemplo:

```text
labels: service_name="core-business" severity_text="info" trace_id="24db4345c9ce04c48c781cc2b268f7ef" span_id="358a395d354285a1"
linha:  job completed
```

## Resultado

Todos os critérios foram atendidos: build e tipos sem erros, os seis containers saudáveis, os quatro cenários com o comportamento documentado, o trace atravessando os quatro serviços e os logs com `trace_id` e `span_id`. A versão foi congelada na tag `v1.0.0`.
