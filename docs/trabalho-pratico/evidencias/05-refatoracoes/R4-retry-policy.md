# R4: política de retry do adapter

- **Branch:** `refactor/r4-retry-policy`
- **PR:** [#9](https://github.com/IsilmeL/observabilidade/pull/9)
- **Dívidas tratadas:** TD-15, TD-06 (parcial) e TD-14 (parcial) ([registro](../02-leitura-de-codigo/divida-tecnica.md))

## 1. Técnicas (catálogo de Fowler, *Refactoring*, 2ª ed.)

| Técnica | Onde |
|---|---|
| [Extract Function](https://refactoring.com/catalog/extractFunction.html) | O laço de tentativas do `POST /execute` sai do handler e vira `callProviderWithRetry()`, em um módulo próprio, `services/agent-adapter/src/provider-retry.ts`. A função devolve um resultado (`success`, `provider_failed` com o último status, ou `unreachable`), e o handler converte esse resultado em resposta HTTP, atributos do span e logs. |
| [Introduce Parameter Object](https://refactoring.com/catalog/introduceParameterObject.html) | As quatro constantes soltas (`MAX_ATTEMPTS`, `RETRYABLE_STATUSES`, `RETRY_DELAY_MS`, `PROVIDER_TIMEOUT_MS`) viram um objeto, `RetryPolicy`, com o valor atual em `PROVIDER_RETRY_POLICY`. Os colaboradores (`fetch`, `sleep` e um callback `onRetry`) também passam a ser parâmetros. |
| [Replace Nested Conditional with Guard Clauses](https://refactoring.com/catalog/replaceNestedConditionalWithGuardClauses.html) | Dentro da função extraída, cada desfecho de uma tentativa (erro de rede, sucesso, status não retentável, última tentativa) retorna logo, sem `break` nem variável de controle. |

## 2. Smells e dívidas

| Smell | Dívida | Antes | Depois |
|---|---|---|---|
| *Long Function* com condicionais aninhadas | TD-15 | Um laço de 44 linhas, dentro do callback do span, misturava HTTP, política de retry, telemetria e a montagem da resposta, com três saídas internas (`return` no erro de rede, `return` no sucesso e `break`) | `callProviderWithRetry` (33 linhas, só HTTP e retry) com cláusulas de guarda; o handler (75 → 61 linhas) só converte o resultado |
| Orçamento de timeout acoplado por comentários (parcial) | TD-06 | Quatro constantes soltas, sem relação explícita com o timeout do `core-business` | A política está em um só objeto, e o pior caso pode ser calculado a partir dele (seção 4). Nenhum timeout mudou |
| Timeout e erro de rede indistintos (parcial) | TD-14 | O erro de rede saía do meio do laço, misturado ao resto | O desfecho `unreachable` é um resultado próprio, com o erro original e o número de tentativas. Distinguir o timeout e decidir se ele deve ter retry continua para um `fix/` |

## 3. Antes → depois

Antes, o laço dentro do span `call-external-agent` (44 linhas, resumido):

```ts
for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
  span.setAttribute('agent.attempts', attempt);
  // ... headers ...
  let res: Response;
  try {
    res = await fetch(/* ... */, { signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
  } catch (err) {
    // span, log e return reply.code(502) ...
  }
  lastStatus = res.status;
  span.setAttribute('agent.provider.status_code', res.status);
  if (res.ok) {
    // json, log e return reply.code(200) ...
  }
  await res.body?.cancel();
  if (!RETRYABLE_STATUSES.has(res.status) || attempt === MAX_ATTEMPTS) break;
  // evento, contador, log e sleep ...
}
// span, log e return reply.code(502) ...
```

Depois, a função extraída, com as cláusulas de guarda:

```ts
export async function callProviderWithRetry(call, policy, { fetch, sleep, onRetry }) {
  let lastStatus: number | null = null;
  for (let attempt = 1; ; attempt++) {
    // ... headers ...
    let res: Response;
    try {
      res = await fetch(call.url, { /* ... */ signal: AbortSignal.timeout(policy.attemptTimeoutMs) });
    } catch (error) {
      return { kind: 'unreachable', error, attempts: attempt, lastStatus };
    }
    lastStatus = res.status;

    if (res.ok) return { kind: 'success', response: res, attempts: attempt, lastStatus };

    await res.body?.cancel();
    if (!policy.retryableStatuses.has(res.status)) return { kind: 'provider_failed', attempts: attempt, lastStatus };
    if (attempt >= policy.maxAttempts) return { kind: 'provider_failed', attempts: attempt, lastStatus };

    onRetry(attempt, res.status);
    await sleep(policy.retryDelayMs);
  }
}
```

E o handler, que converte o resultado:

```ts
const result = await callProviderWithRetry(
  { url: `${deps.externalProviderUrl}/v1/agent/run`, body: JSON.stringify(providerRequest), scenario },
  PROVIDER_RETRY_POLICY,
  { fetch: (url, init) => fetch(url, init), sleep, onRetry: (attempt, status) => { /* evento, contador e log */ } },
);
span.setAttribute('agent.attempts', result.attempts);
if (result.lastStatus !== null) span.setAttribute('agent.provider.status_code', result.lastStatus);
if (result.kind === 'unreachable') { /* span, log e 502 "External provider unreachable" */ }
if (result.kind === 'provider_failed') { /* span, log e 502 com o último status */ }
// sucesso: json, log e 200
```

Os atributos `agent.attempts` e `agent.provider.status_code` eram gravados a cada tentativa e agora são gravados uma vez, com os mesmos valores finais. O span exportado é o mesmo, porque só o valor final de cada atributo vai para o trace. O `res.json()` do sucesso continua no handler, depois dos atributos, como antes.

## 4. Orçamento de timeout (TD-06), quantificado

Nenhum timeout mudou neste PR. Com a política agora em um objeto, o pior caso do adapter é:

| Componente | Valor | Origem |
|---|---|---|
| Tentativas | 2 | `PROVIDER_RETRY_POLICY.maxAttempts` |
| Timeout por tentativa | 5.000 ms | `PROVIDER_RETRY_POLICY.attemptTimeoutMs` |
| Pausa antes do retry | 200 ms | `PROVIDER_RETRY_POLICY.retryDelayMs` |
| **Pior caso do adapter** | **2 × 5.000 + 1 × 200 = 10.200 ms** | |
| Timeout do `core-business` para o adapter | 10.000 ms | `ADAPTER_TIMEOUT_MS` |
| Timeout do `api-gateway` para o `core-business` | 12.000 ms | `UPSTREAM_TIMEOUT_MS` |

- O pior caso do adapter passa **200 ms (2%)** do timeout do `core-business`. Se as duas tentativas esgotarem os 5 s, o core desiste durante a segunda tentativa: o job falha com a mensagem genérica do timeout, e o trabalho do adapter se perde. O gateway (12 s) cobre o core (10 s).
- No protótipo, isso não acontece: cada tentativa do provedor simulado leva no máximo 1.100 + 1.800 ms (cenário `timeout`), então o pior caso real é 2 × 2.900 + 200 = **6.000 ms**, bem abaixo dos 10 s. A dívida aparece com um provedor real e lento.
- O tratamento continua planejado no registro: um PR `fix/timeout-budget` que deriva o timeout do core da política do adapter (ou reduz o timeout por tentativa).

## 5. Como o comportamento preservado foi verificado

- **Testes de caracterização primeiro.** O commit *Characterize POST /execute and its telemetry before extracting the retry* adicionou 12 testes ao handler antigo, que passaram antes de qualquer mudança no código:
  - HTTP (`app.test.ts`, 6): os campos enviados ao provedor e o `content-type`; o 504 repetido (duas tentativas e 502 com 504); o 429 repetido; o retry que falha com status não retentável (504 e depois 500); o 400 sem retry; o provedor inacessível (502 com `providerStatus: null`, sem retry);
  - telemetria (`app.telemetry.test.ts`, 6): com provedores de trace e de métricas em memória, os spans `translate-agent-payload` e `call-external-agent` com seus atributos, o evento `retrying_external_agent` (com `attempt` e `status`), o status do span em cada desfecho, a exceção registrada no erro de rede, e o contador `agent_provider_retries` com a descrição e o label `status_code`.
- **A extração passou nesses testes sem edição.** O commit da extração não altera nenhum arquivo de teste; os 21 testes do `agent-adapter` passaram antes e depois dele.
- **Nomes de spans, atributos, evento, contador e mensagens de log são idênticos.** As mensagens de log (`agent executed`, `retrying external agent`, `external provider unreachable`, `external agent failed`) e seus campos foram conferidas no diff.
- **Suíte e2e sem alteração** (`git diff main -- tests/e2e` vazio).
- **Onde foi testado:** localmente, só lint, verificação de tipos, testes unitários com cobertura e build (Node 24). A stack e a suíte e2e **não foram executadas localmente, e este PR não foi testado no MacBook Neo**. A suíte e2e roda no CI, com a stack inteira, nos runners `ubuntu-24.04` (amd64) e `ubuntu-24.04-arm` (arm64). O PR muda o `package-lock.json` (duas dependências de desenvolvimento), e as regras do projeto pedem o teste no MacBook Neo para considerar uma mudança de dependências validada no alvo; esse teste continua pendente.

## 6. Testes adicionados e cobertura

| Arquivo | Testes | Novos neste PR |
|---|---|---|
| `services/agent-adapter/src/app.test.ts` | 15 | 6 de caracterização de `POST /execute` |
| `services/agent-adapter/src/app.telemetry.test.ts` (novo) | 6 | 6 de caracterização da telemetria: 5 de spans e 1 de métricas |
| `services/agent-adapter/src/provider-retry.test.ts` (novo) | 10 | 10 de `callProviderWithRetry`, com `fetch`, `sleep` e `onRetry` falsos, sem rede nem espera: sucesso na primeira tentativa; 429 e depois 200 (duas tentativas, um `onRetry`, uma pausa); 504 duas vezes; 500 sem retry; erro de rede (`unreachable`, sem retry); erro de rede no retry (mantém o último status); timeout por tentativa passado ao `fetch`; cenário repassado em todas as tentativas; outra política (três tentativas, outra pausa); a política atual |
| **Total do projeto** | **75** (antes: 53) | **22** |

Para os testes de telemetria, o `agent-adapter` ganhou duas dependências de desenvolvimento, `@opentelemetry/sdk-trace` e `@opentelemetry/sdk-metrics` (3.1.1, as versões que já estavam no `package-lock.json`). Elas não entram na imagem, que instala com `--omit=dev`.

Cobertura unitária (`npm run test:coverage`, linhas):

| Escopo | `main` | Este PR |
|---|---|---|
| agent-adapter (serviço inteiro) | 83,3% (45/54) | 91,4% (53/58); `app.ts` e `provider-retry.ts` com 100% das linhas e dos ramos |
| Total (inclui o frontend, sem testes) | 56,5% (210/372) | 58,0% (218/376) |

As linhas descobertas caíram de 162 para 158. As cinco linhas descobertas do `agent-adapter` são o `index.ts` e o `instrumentation.ts`, que não rodam em teste unitário.

## 7. Versões

| Workspace | Antes | Depois |
|---|---|---|
| `@proto/agent-adapter` | 1.0.2 | 1.0.3 |
| `@proto/api-gateway` | 1.0.2 | 1.0.3 |
| `@proto/core-business` | 1.0.2 | 1.0.3 |
| `@proto/external-provider` | 1.0.2 | 1.0.3 |

Só o código do `agent-adapter` mudou. Os outros três serviços também sobem de versão porque o `package-lock.json` mudou (as duas dependências de desenvolvimento), e o lockfile é entrada de imagem de todos os serviços (PLANO.md, seção 1.8): sem o incremento, o `version-check` reprova o PR.

## 8. `git diff --stat main...HEAD` (sem `docs/`)

```
 package-lock.json                                 |  10 +-
 services/agent-adapter/package.json               |   4 +-
 services/agent-adapter/src/app.telemetry.test.ts  | 150 ++++++++++++++++++++++
 services/agent-adapter/src/app.test.ts            |  64 +++++++++
 services/agent-adapter/src/app.ts                 |  90 ++++++-------
 services/agent-adapter/src/provider-retry.test.ts | 134 +++++++++++++++++++
 services/agent-adapter/src/provider-retry.ts      |  77 +++++++++++
 services/api-gateway/package.json                 |   2 +-
 services/core-business/package.json               |   2 +-
 services/external-provider/package.json           |   2 +-
 10 files changed, 473 insertions(+), 62 deletions(-)
```

## 9. CI e SonarQube Cloud

### 9.1 Execuções da pipeline

Cada push no PR dispara duas execuções do workflow `CI`: uma pelo evento `push` e outra pelo `pull_request`. O `version-check` só roda no `pull_request`, e o `release` e o `publish` só rodam na `main`.

| Execução | Evento | Commit | Resultado |
|---|---|---|---|
| [46773268877](https://github.com/IsilmeL/observabilidade/actions/runs/46773268877) | push | `36a365d` | changes, quality, test, sonar, e2e amd64 e e2e arm64 passaram |
| [46773389609](https://github.com/IsilmeL/observabilidade/actions/runs/46773389609) | pull_request | `36a365d` | version-check, changes, quality, test, sonar, e2e amd64 e e2e arm64 passaram |

Todas as verificações passaram na primeira execução. A suíte e2e, sem alteração, passou com a stack inteira nos dois runners, incluindo os testes de telemetria (trace pelos quatro serviços, evento `retrying_external_agent` e logs com `trace_id` e `span_id`). O `version-check` aceitou os quatro serviços em 1.0.3.

### 9.2 SonarQube Cloud no PR

| Medida no código novo | Valor |
|---|---|
| Quality gate | **passou** |
| Issues novas | 0 |
| Issues aceitas | 0 |
| Security hotspots | 0 |
| Cobertura | 100,0% (mínimo do gate: 80%) |
| Duplicação | 0,0% (máximo do gate: 3%) |
