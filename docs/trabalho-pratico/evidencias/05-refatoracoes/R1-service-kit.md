# R1: service kit e app factory

- **Branch:** `refactor/r1-service-kit`
- **PR:** [#6](https://github.com/IsilmeL/observabilidade/pull/6), integrado à `main` por squash no commit `fd92ba8`
- **Dívidas tratadas:** TD-11, TD-17 e TD-18 ([registro](../02-leitura-de-codigo/divida-tecnica.md))

## 1. Técnicas (catálogo de Fowler, *Refactoring*, 2ª ed.)

| Técnica | Onde |
|---|---|
| [Extract Function](https://refactoring.com/catalog/extractFunction.html) | O hook que nomeia o span pela rota, a rota `/health`, o bloco `listen` ou `exit` e a leitura de header viram as funções `createService`, `startService` e `readHeader`. |
| [Move Function](https://refactoring.com/catalog/moveFunction.html) | As funções extraídas vão para o novo pacote `packages/service-kit`. `listenPort` sai de `@proto/otel-common`, que fica só com telemetria, e também vai para o `service-kit`. |
| Separar a construção do início (seam de teste) | Cada serviço ganha `buildApp(deps)` em `src/app.ts`. O `index.ts` só constrói o app e chama `startService`. |

## 2. Smells e dívidas

| Smell | Dívida | Antes | Depois |
|---|---|---|---|
| *Duplicated Code* | TD-18 | O hook de nome de rota (com o mesmo comentário), `/health`, `listen` ou `exit` e a criação do app com o logger estavam copiados nos quatro serviços | Uma cópia, em `packages/service-kit/src/index.ts` |
| *Duplicated Code*, semânticas divergentes | TD-11 | `x-simulate-scenario` lido de três formas: o gateway aceitava só `string` não vazia; o core e o adapter pegavam o primeiro item de um array e descartavam o vazio no repasse; o provider pegava o primeiro item e mantinha o vazio | Uma função, `readHeader(request, name)`, com uma semântica (seção 4) |
| Sem seam de teste | TD-17 | Cada `index.ts` criava o app e chamava `listen()` no topo do módulo. O PR #1 contornou isso com `export const app`, `PORT=0` e `import()` dinâmico nos testes | `buildApp(deps)` cria o app sem abrir porta; os testes usam `app.inject()` |

## 3. Antes → depois

Antes, `services/core-business/src/index.ts` (o mesmo bloco nos quatro serviços):

```ts
const PORT = listenPort(process.env['PORT'], 3002);
const AGENT_ADAPTER_URL = process.env['AGENT_ADAPTER_URL'] || 'http://agent-adapter:3003';
// Exported as a test seam: tests import the module with PORT=0 and drive it with app.inject().
export const app = fastify({ loggerInstance: createLogger(SERVICE_NAME) });
app.addHook('onRequest', async (request) => {
  if (request.routeOptions.url) setHttpRoute(request.routeOptions.url);
});
app.get('/health', async () => ({ status: 'ok' }));
// ... rotas ...
const scenarioHeader = request.headers['x-simulate-scenario'];
const scenario = Array.isArray(scenarioHeader) ? scenarioHeader[0] : scenarioHeader;
// ...
try {
  await app.listen({ host: '0.0.0.0', port: PORT });
} catch (err) {
  app.log.error(err, 'failed to start');
  process.exit(1);
}
```

Depois, `services/core-business/src/index.ts` inteiro:

```ts
import { listenPort, startService } from '@proto/service-kit';
import { buildApp } from './app.js';

const AGENT_ADAPTER_URL = process.env['AGENT_ADAPTER_URL'] || 'http://agent-adapter:3003';

const app = buildApp({ agentAdapterUrl: AGENT_ADAPTER_URL });
await startService(app, listenPort(process.env['PORT'], 3002));
```

A linha da URL padrão é idêntica à da `main`. A seção 10 explica por quê.

E `services/core-business/src/app.ts`:

```ts
export function buildApp(deps: AppDeps): Service {
  const app = createService(SERVICE_NAME);
  // ... as mesmas rotas, agora com `${deps.agentAdapterUrl}/execute` ...
  const scenario = readHeader(request, 'x-simulate-scenario');
  return app;
}
```

### Dependências injetáveis

| Serviço | `buildApp` | Motivo |
|---|---|---|
| api-gateway | `buildApp({ coreBusinessUrl })`, assíncrona | O `await app.register(cors)` precisa terminar antes do hook de API key, para que respostas 401 e 429 continuem levando os headers CORS. O mapa do rate limiter e o timer de limpeza passaram para dentro de `buildApp`: o timer começa ao construir o app e para no `onClose`, e não mais ao importar o módulo. R6 extrai o rate limiter. |
| core-business | `buildApp({ agentAdapterUrl })` | O saldo e o histórico continuam como estado do módulo: encapsulá-los é o escopo de R3 (TD-02). |
| agent-adapter | `buildApp({ externalProviderUrl })` | A política de retry fica para o *Introduce Parameter Object* de R4. |
| external-provider | `buildApp()` | Não tem serviço a jusante. Injetar `random` e `sleep` é o *Parameterize Function* de R5 (TD-19). |

As variáveis de ambiente (`*_URL` e `PORT`) agora só são lidas no `index.ts`, e os padrões continuam os mesmos.

## 4. Semântica de `readHeader`

**Testes de caracterização primeiro.** O commit `Characterize x-simulate-scenario handling in each service` adicionou testes ao código antigo, pela seam do PR #1, antes de qualquer mudança. Eles passaram no código antigo e continuam passando, sem alteração, no novo.

**O que o código antigo fazia de fato.** O Node.js junta headers repetidos que não são especiais (como os `x-*`) em uma única string, `"a, b"`. Isso vale tanto para o HTTP real quanto para o `app.inject()`: verificamos as duas coisas com o Fastify 5. Portanto, nenhum handler recebe um array em `x-simulate-scenario` ou `x-attempt`, e o ramo `Array.isArray` era inalcançável. Pelo HTTP, só três casos são observáveis:

| Entrada | gateway | core-business | agent-adapter | external-provider |
|---|---|---|---|---|
| `timeout` | repassa `timeout` | repassa `timeout` | repassa `timeout` | cenário `timeout` |
| vazio (`""`) | não repassa | não repassa | não repassa | cenário normal |
| ausente | não repassa | não repassa | não repassa | cenário normal |
| repetido (`a`, `b`) | repassa `"a, b"` | repassa `"a, b"` | repassa `"a, b"` | `"a, b"` não é um cenário: normal |

`x-attempt` no provider: vazio ou não numérico vale 1; `"2, 2"` vale 2 (`parseInt` lê o número inicial).

**Semântica escolhida:** `readHeader` devolve uma `string` não vazia ou `undefined`. Se o valor for um array, usa o primeiro item. O vazio vira `undefined`.

**Por quê:**
- Preserva todos os casos observáveis da tabela, nos quatro serviços. O gateway e o provider tinham diferenças só em casos que nunca chegam ao handler (um array) ou que não mudam o resultado (no provider, `""` e `undefined` caem no cenário normal, e `x-attempt` vazio vale 1 nos dois casos).
- "Vazio é ausente" era a regra efetiva de três serviços, que só repassavam o header com `if (scenario)`. Torná-la a regra da função evita repassar um header vazio que o serviço seguinte ignoraria.
- "Primeiro item do array" era a regra de três dos quatro serviços. Ela só se aplica aos poucos headers que o Node.js entrega como array (por exemplo, `set-cookie`), o que deixa a função correta para qualquer header, não só para os dois de hoje.
- Por isso, a suíte e2e passa sem alteração.

## 5. Como o comportamento preservado foi verificado

- **Diff sem espaços entre o `index.ts` antigo e o `app.ts` novo** (`diff -w`) nos quatro serviços: as únicas linhas diferentes são os imports, a criação do app (agora em `createService`), `deps.<serviço>Url` no lugar da constante de ambiente, `readHeader` no lugar da leitura própria e a retirada do bloco `listen`. **Nomes de spans, atributos, métricas, labels e mensagens de log são idênticos.**
- **Testes de caracterização** de header (seção 4): passaram antes e depois sem alteração.
- **Testes básicos do PR #1:** todos os casos foram mantidos e agora usam `buildApp(deps)` com `app.inject()`.
- **Ordem dos hooks do gateway:** dois testes novos fixam que o CORS roda antes da checagem de API key (um 401 leva `access-control-allow-origin`) e que o preflight `OPTIONS` passa sem API key.
- **Suíte e2e sem alteração** (`git diff main -- tests/e2e` vazio): `npm run stack:backend` + `npm run test:e2e` com as imagens reconstruídas, **11/11 testes passando**, incluindo o teste de telemetria (trace atravessando os quatro serviços e logs com `trace_id` e `span_id` no Loki).
- **Onde foi testado:** no **MacBook Neo** (arm64, 8 GB), com `npm run stack:backend` + `npm run test:e2e` passando, e no WSL2 (Linux x86_64). No WSL2, os containers rodavam as versões 1.0.2 com `packages/service-kit/dist`, usando de 53 a 55 MiB dos 256 MiB de cada serviço Node. O CI também roda o e2e em amd64 e arm64.
- **Regra de lint:** `@proto/service-kit` entrou no `noRestrictedImports` de `instrumentation.ts` e do pacote de telemetria. Verificamos que um import de teste em `services/core-business/src/instrumentation.ts` gera erro.

## 6. Testes adicionados e cobertura

| Arquivo | Testes | Novos neste PR |
|---|---|---|
| `packages/service-kit/src/index.test.ts` | 14 | `createService` (2), `startService` (2: escuta em `0.0.0.0`; registra o erro e sai com 1 quando a porta está ocupada), `listenPort` (3, vindos do `otel-common`), `readHeader` (7) |
| `services/api-gateway/src/app.test.ts` | 10 | 4 de caracterização de header + 2 de ordem CORS/API key |
| `services/core-business/src/app.test.ts` | 9 | 4 de caracterização de header |
| `services/agent-adapter/src/app.test.ts` | 9 | 4 de caracterização de header |
| `services/external-provider/src/app.test.ts` | 11 | 5 de caracterização de header (cenário e `x-attempt`) |
| **Total** | **53** (antes: 23) | **30** |

Cobertura unitária (`npm run test:coverage`, linhas), medida no commit integrado (`fd92ba8`):

| Escopo | `main` | Este PR |
|---|---|---|
| service-kit | (não existia) | 100% |
| api-gateway | 80,8% | 78,8% |
| core-business | 92,6% | 91,0% |
| agent-adapter | 86,7% | 83,3% |
| external-provider | 87,9% | 88,5% |
| Total (inclui o frontend, sem testes) | 57,8% (219/379) | 56,5% (210/372) |

As linhas descobertas passaram de 160 para 162. O percentual cai porque as linhas duplicadas removidas eram linhas cobertas, e porque o novo `index.ts` de cada serviço (ler a URL padrão, construir o app e iniciar) não roda em teste unitário. Antes, o `import()` dinâmico executava o módulo inteiro, inclusive o `listen`. Agora, o `startService` é testado uma vez, no `service-kit`. Três das 162 linhas descobertas são as constantes de URL padrão, mantidas idênticas às da `main` no `index.ts` de três serviços (seção 10). Sem elas, seriam 159. No código novo, o SonarQube Cloud mede 87,9% de cobertura (seção 10).

## 7. Versões

| Workspace | Antes | Depois |
|---|---|---|
| `@proto/service-kit` | (novo) | 1.0.0 |
| `@proto/api-gateway` | 1.0.1 | 1.0.2 |
| `@proto/core-business` | 1.0.1 | 1.0.2 |
| `@proto/agent-adapter` | 1.0.1 | 1.0.2 |
| `@proto/external-provider` | 1.0.1 | 1.0.2 |

`@proto/otel-common` perdeu `listenPort`, mas continua na 1.0.0: pacotes não têm imagem própria, e os quatro serviços que o usam já foram incrementados.

## 8. Arquivos que listam os workspaces

- `package.json`: novo script `build:packages`, que compila `otel-common` e depois `service-kit` em ordem explícita, usado por `build` e `typecheck`.
- Os quatro `Dockerfile`: o `service-kit` é copiado, instalado e compilado no estágio `build`, e o seu `dist` é copiado para o estágio `runtime`.
- `.github/workflows/ci.yml`: filtro `service-kit` nas entradas de imagem. O passo `result` já liga cada serviço aos pacotes `@proto/*` de que ele depende, então o `service-kit` passa a ser entrada de imagem dos quatro.
- `vitest.config.ts`: alias de `@proto/service-kit` para o código-fonte, como o do `otel-common`.
- `biome.json`: regra de import restrito.
- `README.md`: layout do repositório.

## 9. `git diff --stat main...HEAD` (sem `docs/`)

```
 .github/workflows/ci.yml                           |   1 +
 README.md                                          |   3 +-
 biome.json                                         |   7 +-
 package-lock.json                                  |  30 ++-
 package.json                                       |   5 +-
 packages/otel-common/src/index.test.ts             |  17 --
 packages/otel-common/src/index.ts                  |   8 -
 packages/service-kit/package.json                  |  29 +++
 packages/service-kit/src/index.test.ts             | 112 +++++++++++
 packages/service-kit/src/index.ts                  |  62 +++++++
 packages/service-kit/tsconfig.json                 |  10 +
 services/agent-adapter/Dockerfile                  |  11 +-
 services/agent-adapter/package.json                |   3 +-
 .../src/{index.test.ts => app.test.ts}             |  36 +++-
 services/agent-adapter/src/app.ts                  | 148 +++++++++++++++
 services/agent-adapter/src/index.ts                | 159 +---------------
 services/api-gateway/Dockerfile                    |  11 +-
 services/api-gateway/package.json                  |   3 +-
 .../api-gateway/src/{index.test.ts => app.test.ts} |  58 +++++-
 services/api-gateway/src/app.ts                    |  98 ++++++++++
 services/api-gateway/src/index.ts                  | 102 +---------
 services/core-business/Dockerfile                  |  11 +-
 services/core-business/package.json                |   3 +-
 .../src/{index.test.ts => app.test.ts}             |  41 +++-
 services/core-business/src/app.ts                  | 195 +++++++++++++++++++
 services/core-business/src/index.ts                | 206 +--------------------
 services/external-provider/Dockerfile              |  11 +-
 services/external-provider/package.json            |   3 +-
 .../src/{index.test.ts => app.test.ts}             |  38 +++-
 services/external-provider/src/app.ts              |  66 +++++++
 services/external-provider/src/index.ts            |  86 +--------
 vitest.config.ts                                   |   5 +-
 32 files changed, 975 insertions(+), 603 deletions(-)
```

## 10. CI e SonarQube Cloud

### 10.1 Execuções da pipeline

Cada push no PR dispara duas execuções do workflow `CI`: uma pelo evento `push` e outra pelo `pull_request`. O `version-check` só roda no `pull_request`, e o `release` e o `publish` só rodam na `main`.

| Execução | Evento | Commit | Resultado |
|---|---|---|---|
| [46759867819](https://github.com/IsilmeL/observabilidade/actions/runs/46759867819) | push | `234d86c` | changes, quality, test, e2e amd64 e e2e arm64 passaram; **`sonar` falhou no quality gate** (seção 10.2) |
| [46759875768](https://github.com/IsilmeL/observabilidade/actions/runs/46759875768) | pull_request | `234d86c` | version-check, changes, quality, test, e2e amd64 e e2e arm64 passaram; **`sonar` falhou no quality gate** |
| [46762532921](https://github.com/IsilmeL/observabilidade/actions/runs/46762532921) | push | `be39c46` | todos os jobs executados passaram, inclusive o `sonar` |
| [46762537945](https://github.com/IsilmeL/observabilidade/actions/runs/46762537945) | pull_request | `be39c46` | todos os jobs executados passaram, inclusive o `version-check` e o `sonar` |
| [46764633810](https://github.com/IsilmeL/observabilidade/actions/runs/46764633810) | push na `main` (merge) | `fd92ba8` | changes, quality, test, sonar, e2e amd64, e2e arm64 e os quatro `publish` passaram. Foram publicadas as tags `1.0.2`, `latest` e `sha-fd92ba8` dos quatro serviços. O `version-check` e o `release` foram pulados, como esperado na `main` |

![Checks do PR #6 no merge: 19 checks passaram](../screenshots/05-R1-checks.png)

### 10.2 Quality gate reprovado na primeira execução

Na primeira execução (commit `234d86c`), o gate falhou em uma única condição: *Vulnerabilities with severity Minor found (required < Minor)*. O gate não aceita nenhuma vulnerabilidade nova com severidade Minor ou maior no código novo. As outras condições passaram: cobertura de 85,4% e duplicação de 0,0% no código novo.

As três vulnerabilidades eram a regra `typescript:S5332` (*Using http protocol is insecure*), na URL padrão `http://` do serviço seguinte, no `index.ts` de agent-adapter, api-gateway e core-business. Não eram achados novos: são as mesmas três ocorrências da análise inicial, classificadas como **intencionais** em [resultado.md](../03-analise-estatica-inicial/resultado.md). São nomes da rede interna do Compose, sem TLS entre containers, e podem ser sobrescritos por variável de ambiente. A refatoração reescreveu essas linhas, levando a URL para dentro da chamada a `buildApp` (`agentAdapterUrl: process.env['AGENT_ADAPTER_URL'] || 'http://agent-adapter:3003'`). Por isso, o SonarQube Cloud deixou de associá-las às issues que já existiam na `main` e as contou como vulnerabilidades novas.

**Correção** (commit `be39c46`, *Keep the downstream URL defaults identical to main*): em cada serviço, a linha da URL padrão voltou a ser idêntica à da `main` (`const AGENT_ADAPTER_URL = process.env['AGENT_ADAPTER_URL'] || 'http://agent-adapter:3003';`), e a constante é passada para `buildApp`. O SonarQube Cloud voltou a tratá-las como as mesmas issues já existentes, que continuam abertas e registradas na `main`. Nenhuma ocorrência foi suprimida com `NOSONAR` nem marcada como aceita, e o gate não mudou. O comportamento é o mesmo. O custo são três linhas a mais sem cobertura unitária (seção 6).

### 10.3 Resultado final no PR

Análise do commit `be39c46`:

| Medida no código novo | Valor |
|---|---|
| Quality gate | **passou** |
| Issues novas | 5 (*code smells*, nenhuma vulnerabilidade ou bug) |
| Issues aceitas | 0 |
| Riscos de dependência novos | 0 |
| Security hotspots | 0 |
| Cobertura | 87,9% (mínimo do gate: 80%) |
| Duplicação | 0,0% (máximo do gate: 3%) |

![Comentário do SonarQube Cloud no PR #6: quality gate aprovado](../screenshots/05-R1-sonar-comentario.png)

As cinco issues novas são da regra `typescript:S7503` (*async function has no await*), severidade Minor. Não são código novo de fato: são os mesmos handlers que já tinham S7503 na `main`, movidos de `index.ts` para `app.ts` e para o `service-kit`. Na análise da `main` após o merge, o SonarQube Cloud fechou como corrigidas as 12 ocorrências de S7503 dos quatro `index.ts`, e restaram 5:

| Onde | O que é | Antes (na `main`) | Classificação |
|---|---|---|---|
| `packages/service-kit/src/index.ts:26` | hook `onRequest` que nomeia o span pela rota | 4 cópias, uma por serviço | falso positivo ([resultado.md](../03-analise-estatica-inicial/resultado.md)): no Fastify, o hook é `async` ou recebe `done` |
| `services/core-business/src/app.ts:72` e `:74` | `GET /jobs` e `POST /credits/reset` | os mesmos handlers | dívida cosmética ([resultado.md](../03-analise-estatica-inicial/resultado.md)); as rotas mudam em R3 (TD-02) |
| `services/api-gateway/src/app.ts:51` | hook de API key e rate limit | o mesmo hook | falso positivo, pelo mesmo motivo do hook de rota. Não aparece na análise da v1.0.0 |
| `services/agent-adapter/src/app.ts:70` | handler de `POST /execute` | o mesmo handler | cosmético: o `await` fica dentro do callback do span `call-external-agent`, cuja Promise o handler devolve. R4 reescreve esse handler. Não aparece na análise da v1.0.0 |

As quatro ocorrências da rota `/health` desapareceram: a rota agora existe uma vez só, no `createService`, e é escrita sem `async` (`() => Promise.resolve({ status: 'ok' })`).
