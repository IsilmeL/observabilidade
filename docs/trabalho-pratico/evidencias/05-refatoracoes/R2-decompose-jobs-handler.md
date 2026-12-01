# R2: decompor o handler de jobs

- **Branch:** `refactor/r2-decompose-jobs-handler`
- **PR:** [#8](https://github.com/IsilmeL/observabilidade/pull/8)
- **Dívidas tratadas:** TD-01, TD-04 e TD-16 (parcial) ([registro](../02-leitura-de-codigo/divida-tecnica.md))

## 1. Técnicas (catálogo de Fowler, *Refactoring*, 2ª ed.)

| Técnica | Onde |
|---|---|
| [Extract Function](https://refactoring.com/catalog/extractFunction.html) | O handler `POST /jobs` do `core-business` vira uma sequência de quatro chamadas: `validateJob`, `callAgentAdapter`, `settleCredits` e `recordOutcome`. Cada função é dona de uma etapa e do seu span. A regra de preço ganha nome: `creditCost(tokensUsed)`. |
| [Change Function Declaration](https://refactoring.com/catalog/changeFunctionDeclaration.html) | O span `prepare-agent-context` passa a se chamar `call-agent-adapter`, o nome do que ele faz: a chamada HTTP ao `agent-adapter`. |

## 2. Smells e dívidas

| Smell | Dívida | Antes | Depois |
|---|---|---|---|
| *Long Function* | TD-01 | Um handler de 97 linhas misturava validação, chamada HTTP, cobrança, histórico, métricas e logs | Um handler de 25 linhas que chama quatro funções nomeadas, cada uma com uma responsabilidade |
| *Mysterious Name* | TD-04 | O span `prepare-agent-context` fazia a chamada HTTP ao adapter | Span `call-agent-adapter`, criado pela função `callAgentAdapter` |
| Número mágico (parcial) | TD-16 | `Math.ceil(outcome.result.tokensUsed / 10)` no meio da liquidação | `creditCost(tokensUsed)`, com a regra documentada e testada. O literal `10` vira constante em R7 (*Replace Magic Literal*) |

## 3. Antes → depois

Antes, o handler em `services/core-business/src/app.ts` (97 linhas, resumido):

```ts
async (request, reply) => {
  // ... ids, traceId, cenário ...
  // 1. validate-job-and-credits
  const rejection = tracer.startActiveSpan('validate-job-and-credits', (span) => { /* 17 linhas */ });
  if (rejection) { /* log e 400/422 */ }
  const agentType = request.body.agentType as AgentType;
  // 2. prepare-agent-context
  const outcome = await tracer.startActiveSpan('prepare-agent-context', async (span) => { /* 23 linhas: fetch ao adapter */ });
  // 3. settle-credits
  const job = tracer.startActiveSpan('settle-credits', (span) => { /* 28 linhas: custo, saldo, atributos */ });
  const durationMs = Math.round(performance.now() - startedAt);
  // ... histórico, três métricas, log e 201/502 ...
}
```

Depois, o handler inteiro:

```ts
async (request, reply) => {
  const startedAt = performance.now();
  const jobId = randomUUID();
  const { jobName, agentType, inputData } = request.body;
  const traceId = trace.getActiveSpan()?.spanContext().traceId ?? '';
  const scenario = readHeader(request, 'x-simulate-scenario');

  const rejection = validateJob(jobId, agentType);
  if (rejection) {
    request.log.warn({ jobId, jobName, reason: rejection.error }, 'job rejected');
    return reply.code(rejection.code).send({ error: rejection.error, traceId });
  }
  const job: JobContext = { jobId, jobName, agentType: agentType as AgentType, traceId };

  const outcome = await callAgentAdapter(deps, job, inputData, scenario);
  const settled = settleCredits(job, outcome);
  const record = recordOutcome(settled, Math.round(performance.now() - startedAt));

  if (record.status === 'COMPLETED') {
    request.log.info({ jobId, agentType, creditsConsumed: record.creditsConsumed, balance }, 'job completed');
    return reply.code(201).send(record);
  }
  request.log.error({ jobId, agentType, error: record.error }, 'job failed');
  return reply.code(502).send(record);
}
```

| Função | Span | Responsabilidade |
|---|---|---|
| `validateJob(jobId, agentType)` | `validate-job-and-credits` | Tipo de agente conhecido e saldo mínimo; devolve o motivo da rejeição (400 ou 422) ou `null` |
| `callAgentAdapter(deps, job, inputData, scenario)` | `call-agent-adapter` | `POST /execute` no adapter, com o cenário e o timeout; nunca lança exceção: a falha volta como resultado |
| `settleCredits(job, outcome)` | `settle-credits` | Cobra `creditCost` limitado ao saldo, ou registra a falha no span; monta o registro do job |
| `recordOutcome(job, durationMs)` | — | Histórico (mais recente primeiro, até 50) e as métricas `agent_jobs` e `agent_job_duration` |
| `creditCost(tokensUsed)` | — | Um crédito por bloco de 10 tokens iniciado |

`buildApp` recebe uma dependência opcional nova, `adapterTimeoutMs`, com o mesmo padrão de antes (10 s). Ela só existe para que um teste unitário cubra o timeout do adapter sem esperar 10 s. O cast `as AgentType` continua: removê-lo é o escopo de R7 (TD-09). O saldo e o histórico continuam como estado do módulo, que R3 encapsula (TD-02).

## 4. Mudança intencional de telemetria

A **única** mudança de telemetria deste PR é o nome do span `prepare-agent-context` → `call-agent-adapter`. Os atributos do span não mudam.

| Onde o nome aparecia | O que foi feito |
|---|---|
| `services/core-business/src/app.ts` | Renomeado |
| `RUNBOOK.md` (árvore de spans da seção de traces e a lista de spans que levam o nome do job) | Atualizado |
| `tests/e2e/telemetry.test.ts`, linha 87 | O nome esperado foi atualizado. É a **única** alteração na suíte e2e (ver abaixo) |
| Dashboards do Grafana (`infra/grafana/dashboards`) | Nenhuma ocorrência: os painéis não consultam nomes de span |
| Evidências da v1.0.0 (`verificacao-execucao.md`, `abstracao-passo-a-passo.md`, `divida-tecnica.md`) | Mantidas: descrevem a v1.0.0, quando o span tinha o nome antigo |

**Exceção à regra da suíte e2e inalterada.** O PLANO.md (seção 1.5, regra 2) pede que a suíte e2e passe sem alteração, mas o teste de telemetria verifica o nome do span. A regra 5 permite um renome declarado no PR. Por isso, a única linha alterada na suíte é o nome esperado (`git diff main -- tests/e2e`):

```diff
-      expect.arrayContaining(['validate-job-and-credits', 'prepare-agent-context', 'settle-credits', 'call-external-agent']),
+      expect.arrayContaining(['validate-job-and-credits', 'call-agent-adapter', 'settle-credits', 'call-external-agent']),
```

O renome está em um commit separado (*Rename the span prepare-agent-context to call-agent-adapter*), depois da extração, para que a extração em si tenha sido validada com a telemetria antiga.

## 5. Como o comportamento preservado foi verificado

- **Testes de caracterização primeiro.** O commit *Characterize POST /jobs and its telemetry before decomposing it* adicionou 14 testes ao handler antigo, que passaram antes de qualquer mudança no código:
  - HTTP (`app.test.ts`): o corpo e os headers enviados ao adapter, a ordem dos campos do registro do job, o arredondamento do custo, a cobrança limitada ao saldo seguida do 422, a mensagem "Agent adapter returned 503", o adapter inacessível ("fetch failed"), os jobs falhos no histórico, o limite de 50 jobs e a rejeição fora do histórico;
  - telemetria (`app.telemetry.test.ts`): com provedores de trace e de métricas em memória, os nomes, atributos e status dos spans nos casos de sucesso, falha, 400 e 422, e os nomes, descrições e labels das três métricas.
- **A extração passou nesses testes sem edição.** O commit da extração não altera nenhum arquivo de teste; os 23 testes do `core-business` passaram antes e depois dele.
- **O renome alterou só o nome esperado** nos testes de telemetria (unitário e e2e).
- **Mantido de propósito, sem correção** (PLANO.md, seção 1.5, regra 2): a cobrança limitada ao saldo (TD-03), o `createdAt` definido na liquidação (TD-13), a falha da chamada registrada só em `settle-credits` (TD-05, agora fixada por teste) e o `res.json()` antes de `res.ok` (TD-07). Cada um tem um `fix/` planejado no registro.
- **Mensagens de log, métricas, labels e os demais spans e atributos são idênticos**, conferidos pelos testes de telemetria.
- **Suíte e2e e onde foi testado:** a suíte e2e rodou no CI, com a stack inteira compilada deste commit, nos runners `ubuntu-24.04` (amd64) e `ubuntu-24.04-arm` (arm64), incluindo o teste de telemetria (trace pelos quatro serviços e logs com `trace_id` e `span_id`). Localmente, no MacBook Neo, rodaram `npm ci`, lint, typecheck, testes unitários com cobertura e build. **A stack e a suíte e2e não foram executadas no MacBook Neo** neste PR; a única mudança de dependências são duas dependências de desenvolvimento, que não entram na imagem.

## 6. Testes adicionados e cobertura

| Arquivo | Testes | Novos neste PR |
|---|---|---|
| `services/core-business/src/app.test.ts` | 20 | 11: 9 de caracterização de `POST /jobs`, 1 de timeout do adapter (pela nova dependência `adapterTimeoutMs`) e 1 de `creditCost` |
| `services/core-business/src/app.telemetry.test.ts` (novo) | 5 | 5 de caracterização da telemetria: 4 de spans e 1 de métricas |
| **Total do projeto** | **69** (antes: 53) | **16** |

Para os testes de telemetria, o `core-business` ganhou duas dependências de desenvolvimento, `@opentelemetry/sdk-trace` e `@opentelemetry/sdk-metrics` (3.1.1, as versões que já estavam no `package-lock.json`). Elas não entram na imagem, que instala com `--omit=dev`.

Cobertura unitária (`npm run test:coverage`, linhas):

| Escopo | `main` | Este PR |
|---|---|---|
| core-business (`src/app.ts`) | 91,0% (81/89, serviço inteiro) | 94,7% (89/94, serviço inteiro); `app.ts` 100% das linhas e 25 de 26 ramos |
| Total (inclui o frontend, sem testes) | 56,5% (210/372) | 57,8% (218/377) |

As linhas descobertas caíram de 162 para 159. As cinco linhas descobertas do `core-business` são o `index.ts` e o `instrumentation.ts`, que não rodam em teste unitário.

## 7. Versões

| Workspace | Antes | Depois |
|---|---|---|
| `@proto/core-business` | 1.0.2 | 1.0.3 |
| `@proto/api-gateway` | 1.0.2 | 1.0.3 |
| `@proto/agent-adapter` | 1.0.2 | 1.0.3 |
| `@proto/external-provider` | 1.0.2 | 1.0.3 |

Só o código do `core-business` mudou. Os outros três serviços foram incrementados porque as duas dependências de desenvolvimento novas alteram o `package-lock.json` da raiz, que é entrada de imagem de todos os serviços (PLANO.md, seção 1.8). Na primeira execução, o `version-check` falhou por isso (seção 9).

## 8. `git diff --stat main...HEAD` (sem `docs/`)

```
 RUNBOOK.md                                       |   4 +-
 package-lock.json                                |  10 +-
 services/agent-adapter/package.json              |   2 +-
 services/api-gateway/package.json                |   2 +-
 services/core-business/package.json              |   4 +-
 services/core-business/src/app.telemetry.test.ts | 160 ++++++++++++++++++
 services/core-business/src/app.test.ts           | 161 +++++++++++++++++-
 services/core-business/src/app.ts                | 201 ++++++++++++++---------
 services/external-provider/package.json          |   2 +-
 tests/e2e/telemetry.test.ts                      |   2 +-
 10 files changed, 453 insertions(+), 95 deletions(-)
```

## 9. CI e SonarQube Cloud

### 9.1 Execuções da pipeline

| Execução | Evento | Commit | Resultado |
|---|---|---|---|
| [46772420087](https://github.com/IsilmeL/observabilidade/actions/runs/46772420087) | push | `a0b7fe5` | changes, quality, test, sonar, e2e amd64 e e2e arm64 passaram |
| [46772499915](https://github.com/IsilmeL/observabilidade/actions/runs/46772499915) | pull_request | `a0b7fe5` | os mesmos jobs passaram, mas **`version-check` falhou**: "These services changed without a higher version: api-gateway (1.0.2 -> 1.0.2), agent-adapter (1.0.2 -> 1.0.2), external-provider (1.0.2 -> 1.0.2)" |
| [46773162025](https://github.com/IsilmeL/observabilidade/actions/runs/46773162025) | push | `79f4a85` | todos os jobs executados passaram |
| [46773168891](https://github.com/IsilmeL/observabilidade/actions/runs/46773168891) | pull_request | `79f4a85` | todos os jobs executados passaram, inclusive o `version-check` |

**Falha do `version-check`.** Só o código do `core-business` mudou, mas o `package-lock.json` da raiz mudou com as duas dependências de desenvolvimento dos testes de telemetria. O lockfile é entrada de imagem de todos os serviços, então a regra da seção 1.8 do PLANO.md exige incrementar os quatro. A correção (commit `79f4a85`) levou `api-gateway`, `agent-adapter` e `external-provider` para 1.0.3. A verificação funcionou como projetada: o filtro não distingue dependências de desenvolvimento, que não entram na imagem.

### 9.2 SonarQube Cloud no PR

| Medida no código novo | Valor |
|---|---|
| Quality gate | **passou** |
| Issues novas | 0 |
| Cobertura | 98,6% (mínimo do gate: 80%) |
| Duplicação | 0,0% (máximo do gate: 3%) |

As duas ocorrências de S7503 em `GET /jobs` e `POST /credits/reset` continuam abertas: essas rotas não mudaram neste PR e são tocadas em R3.
