# R3: ledger de créditos e histórico de jobs

- **Branch:** `refactor/r3-credit-ledger`
- **PR:** [#10](https://github.com/IsilmeL/observabilidade/pull/10)
- **Dívidas tratadas:** TD-02; prepara o `fix/` de TD-03 ([registro](../02-leitura-de-codigo/divida-tecnica.md))

## 1. Técnicas (catálogo de Fowler, *Refactoring*, 2ª ed.)

| Técnica | Onde |
|---|---|
| [Encapsulate Variable](https://refactoring.com/catalog/encapsulateVariable.html) | `balance` e `history` deixam de ser variáveis de módulo lidas e escritas diretamente por três rotas e três funções. Toda leitura e escrita passa por métodos. |
| [Extract Class](https://refactoring.com/catalog/extractClass.html) | `CreditLedger` (`credit-ledger.ts`): `balance`, `canStart(min)`, `charge(cost)` com o mesmo limite ao saldo e `reset()`. `JobHistory` (`job-history.ts`): `add()` com o limite de 50 e `list()`, do mais recente ao mais antigo. |

## 2. Smells e dívidas

| Smell | Dívida | Antes | Depois |
|---|---|---|---|
| *Global Data* | TD-02 | `let balance` e `const history` no topo de `app.ts`, compartilhados por todos os apps criados no processo | Cada `buildApp` recebe (ou cria) o seu `CreditLedger` e o seu `JobHistory`; o `index.ts` cria as instâncias e as injeta por `deps` |
| *Mutable Data* | TD-02 | `balance -= creditsConsumed` em `settleCredits`, `balance = INITIAL_BALANCE` em `POST /credits/reset`, `history.unshift` e `history.length = 50` em `recordOutcome` | O saldo só muda por `charge()` e `reset()`; o histórico só muda por `add()`. Os campos são privados (`#balance`, `#jobs`) e `list()` devolve uma cópia |

## 3. Antes → depois

Antes (`services/core-business/src/app.ts` na `main`):

```ts
let balance = INITIAL_BALANCE;
const history: JobRecord[] = [];

// validateJob
if (balance < MIN_BALANCE) { /* 422 */ }

// settleCredits
const creditsConsumed = Math.min(creditCost(outcome.result.tokensUsed), balance);
balance -= creditsConsumed;

// recordOutcome
history.unshift(record);
if (history.length > HISTORY_SIZE) history.length = HISTORY_SIZE;

// rotas
app.get('/jobs', async () => ({ balance, jobs: history }));
app.post('/credits/reset', async (request) => { balance = INITIAL_BALANCE; /* ... */ });
```

Depois:

```ts
// credit-ledger.ts
export class CreditLedger {
  #balance: number;
  constructor(private readonly initialBalance = INITIAL_BALANCE) { this.#balance = initialBalance; }
  get balance(): number { return this.#balance; }
  canStart(minimum: number): boolean { return this.#balance >= minimum; }
  charge(cost: number): number {
    const charged = Math.min(cost, this.#balance);
    this.#balance -= charged;
    return charged;
  }
  reset(): number { this.#balance = this.initialBalance; return this.#balance; }
}

// app.ts
export function buildApp(deps: AppDeps): Service {
  const ledger = deps.ledger ?? new CreditLedger();
  const history = deps.history ?? new JobHistory<JobRecord>();
  app.get('/jobs', () => Promise.resolve({ balance: ledger.balance, jobs: history.list() }));
  // validateJob(ledger, ...), settleCredits(ledger, ...), recordOutcome(history, ...)
}

// index.ts
const app = buildApp({ agentAdapterUrl: AGENT_ADAPTER_URL, ledger: new CreditLedger(), history: new JobHistory<JobRecord>() });
```

`ledger` e `history` são opcionais em `AppDeps`: sem eles, `buildApp` cria instâncias novas. As rotas `GET /jobs` e `POST /credits/reset` deixam de ser funções `async` sem `await` e devolvem `Promise.resolve(...)`, como a rota `/health` do `service-kit` desde R1. O Fastify trata as duas formas pelo mesmo caminho (a resposta é uma Promise), e isso fecha as duas ocorrências de S7503 que o R1 deixou anotadas para R3.

## 4. A condição de corrida fica (TD-03), e como a nova classe reduz o `fix/`

O comportamento é preservado **inclusive** a separação entre checar e cobrar: `canStart(50)` roda na validação, `charge(custo)` roda na liquidação, e entre os dois há o `await` da chamada ao adapter. Jobs concorrentes passam juntos pela checagem, e `charge()` continua limitando a cobrança ao saldo, sem log nem atributo indicando o desconto. Um teste unitário de `CreditLedger` fixa esse comportamento (dois jobs passam pela checagem com saldo 60; o segundo é cobrado em 20, não em 40).

Antes de R3, a correção exigiria mudar a validação, a liquidação e os dois spans dentro de `app.ts`, mexendo em estado global. Agora ela fica quase toda dentro de `CreditLedger`, no PR `fix/credit-reservation` (correção de defeito, não refatoração):

1. `reserve(maxCost): Reservation | null` substitui `canStart`: separa o custo máximo (85 créditos, para 850 tokens) do saldo disponível no momento da validação, ou recusa com 422;
2. `settle(reservation, cost)` cobra o custo real e devolve a diferença; `release(reservation)` devolve tudo quando o job falha;
3. `balance` passa a mostrar o saldo disponível, e um atributo `credits.reserved` (ou um log) aparece no span.

O handler muda em duas linhas (`reserve` na validação, `settle`/`release` na liquidação), e os testes unitários do ledger cobrem a concorrência sem HTTP.

## 5. Como o comportamento preservado foi verificado

- **Testes de caracterização já existentes.** R2 deixou 25 testes no `core-business` que fixam códigos HTTP, corpo e ordem dos campos, cálculo e limite do crédito, histórico com 50 jobs, 422 sem chamar o adapter e, com provedores em memória, nomes, atributos e status dos spans e nomes, descrições e labels das métricas (incluindo `credits.balance` nos três spans).
- **A extração passou nesses testes sem edição.** O commit *Encapsulate the credit balance and job history in CreditLedger and JobHistory* não altera nenhum arquivo de teste: os 25 testes passaram antes e depois dele.
- **Depois da extração**, um segundo commit troca a preparação de `app.test.ts` (que zerava o saldo global com `POST /credits/reset`) por instâncias novas injetadas em cada teste, e acrescenta os testes que só a injeção permite. Os testes de telemetria não mudaram.
- **Mantidos de propósito, sem correção:** o limite da cobrança ao saldo e a corrida entre checar e cobrar (TD-03), e os demais itens que R2 já listou (TD-05, TD-07, TD-13).
- **Nomes de spans, atributos, métricas, labels, mensagens de log e respostas são idênticos.** A única diferença observável é que dois apps criados no mesmo processo não compartilham mais o saldo, o que só acontecia em testes: em produção, cada processo cria um único app.
- **Suíte e2e:** sem nenhuma alteração. Roda no CI com a stack inteira, nos runners amd64 e arm64 (seção 9). Localmente, no MacBook Neo, rodaram lint, typecheck, testes unitários com cobertura e build. Este PR não muda Docker, dependências nem memória.

## 6. Testes adicionados e cobertura

| Arquivo | Testes | Novos neste PR |
|---|---|---|
| `services/core-business/src/credit-ledger.test.ts` (novo) | 7 | 7: saldo inicial, checagem do mínimo, cobrança, limite ao saldo, a corrida de TD-03, `reset` e instâncias independentes |
| `services/core-business/src/job-history.test.ts` (novo) | 4 | 4: vazio com capacidade 50, ordem do mais recente, descarte acima da capacidade, `list()` devolve cópia |
| `services/core-business/src/app.test.ts` | 25 | 5 pela nova seam: cobrança e histórico nas instâncias injetadas, 422 com ledger abaixo do mínimo, `reset` para o saldo inicial do ledger injetado, capacidade do histórico injetado e apps sem estado compartilhado |
| `services/core-business/src/app.telemetry.test.ts` | 5 | 0 (sem alteração) |
| **Total do projeto** | **107** (antes: 91) | **16** |

Cobertura unitária (`npm run test:coverage`, linhas):

| Escopo | `main` | Este PR |
|---|---|---|
| core-business `app.ts` | 100% | 100% (86/86 linhas; 27 de 28 ramos) |
| `credit-ledger.ts` e `job-history.ts` | — | 100% (10/10 e 6/6) |
| Total (inclui o frontend, sem testes) | 59,3% (226/381) | 60,7% (239/394) |

As linhas descobertas continuam 155: as linhas novas estão todas cobertas. As cinco descobertas do `core-business` são o `index.ts` e o `instrumentation.ts`, que não rodam em teste unitário.

## 7. Versões

| Workspace | Antes | Depois |
|---|---|---|
| `@proto/core-business` | 1.0.4 | 1.0.5 |

Só o `core-business` mudou. O `package-lock.json` não foi alterado (não há dependência nova), então os outros serviços não precisam de incremento.

## 8. `git diff --stat main...HEAD` (sem `docs/`)

```
 services/core-business/package.json              |  2 +-
 services/core-business/src/app.test.ts           | 99 +++++++++++++++++++++---
 services/core-business/src/app.ts                | 50 ++++++------
 services/core-business/src/credit-ledger.test.ts | 57 ++++++++++++++
 services/core-business/src/credit-ledger.ts      | 39 ++++++++++
 services/core-business/src/index.ts              | 10 ++-
 services/core-business/src/job-history.test.ts   | 34 ++++++++
 services/core-business/src/job-history.ts        | 20 +++++
 8 files changed, 273 insertions(+), 38 deletions(-)
```

## 9. CI e SonarQube Cloud

### 9.1 Execuções da pipeline

| Execução | Evento | Commit | Resultado |
|---|---|---|---|
| [46780241437](https://github.com/IsilmeL/observabilidade/actions/runs/46780241437) | push | `4e9ed7d` | changes, quality, test, sonar, e2e amd64 e e2e arm64 passaram |
| [46780294769](https://github.com/IsilmeL/observabilidade/actions/runs/46780294769) | pull_request | `4e9ed7d` | todos os jobs executados passaram, inclusive o `version-check` (só o `core-business` mudou, 1.0.4 → 1.0.5) |

Verde na primeira execução. Os jobs e2e (stack inteira, telemetria incluída) levaram de 1min56s a 2min30s.

### 9.2 SonarQube Cloud no PR

| Medida no código novo | Valor |
|---|---|
| Quality gate | **passou** |
| Issues novas | 0 |
| Cobertura | 97,6% (mínimo do gate: 80%) |
| Duplicação | 0,0% (máximo do gate: 3%) |
| Security hotspots | 0 |

O fechamento das duas ocorrências de S7503 em `GET /jobs` e `POST /credits/reset` aparece na análise da `main` depois do merge.

## 10. Registro de dívida técnica

Além do status de TD-02, este PR remove do registro três linhas duplicadas (TD-14, TD-15 e TD-16 com status "aberta"), que sobraram do merge de R2 e R4. Ficam as versões atualizadas por esses PRs.
