# Pipeline de CI/CD

Item 4 do trabalho. A pipeline está em [.github/workflows/ci.yml](../../../../.github/workflows/ci.yml) e roda no GitHub Actions a cada push em qualquer branch, a cada push de tag `v*`, a cada pull request para a `main` e sob demanda (`workflow_dispatch`).

## 1. Método: Integração Contínua e Entrega Contínua

Adotamos **Integração Contínua** (CI) em todo commit e todo PR, e **Entrega Contínua** (*Continuous Delivery*), não Implantação Contínua (*Continuous Deployment*).

- **Integração Contínua:** cada push e cada PR passam por lint, verificação de tipos, testes unitários com cobertura, análise do SonarQube Cloud e testes end-to-end com a aplicação inteira no ar. Um PR só pode ser mergeado com a pipeline verde (proteção da `main`).
- **Entrega Contínua:** todo merge na `main` que incrementa a versão de um serviço gera imagens multi-arquitetura testadas e publicadas no GHCR, prontas para implantar (`ghcr.io/isilmel/observabilidade-<serviço>:<versão>`).
- **Por que não Implantação Contínua:** o alvo de produção é um MacBook pessoal de 8 GB, sem servidor ligado o tempo todo e sem endereço acessível pelo GitHub. A implantação é, portanto, um passo deliberado de um comando: `npm run deploy -- <versão>` (`scripts/stack.sh deploy`), que baixa as imagens publicadas e sobe a stack sem compilar nada.
- **Implantação efêmera a cada commit:** mesmo sem implantação contínua em produção, cada commit **é implantado automaticamente** em um ambiente efêmero, o runner do job `e2e`. A stack inteira sobe com Docker Compose, a suíte e2e roda contra ela, e o ambiente é destruído no fim.

## 2. Jobs

```mermaid
flowchart LR
    C["changes<br/>o que mudou"]
    V["version-check<br/>(só em PR)"]
    Q["quality<br/>lint + typecheck"]
    T["test<br/>build + unit + cobertura"]
    S["sonar<br/>análise + quality gate"]
    E1["e2e<br/>ubuntu-24.04 (amd64)"]
    E2["e2e<br/>ubuntu-24.04-arm (arm64)"]
    P["publish<br/>(só na main)<br/>imagens multi-arch"]
    R["release<br/>(só em tag v*)"]

    C --> V
    C --> Q --> T
    T --> S
    T --> E1 & E2
    E1 & E2 --> P
    C --> R
```

A ordem segue um princípio: **falhar rápido nas verificações mais baratas**. Lint e tipos levam segundos; testes unitários, menos de um segundo depois da instalação; o e2e leva minutos, porque compila quatro imagens e sobe seis containers.

| # | Job | Quando roda | Comandos, em ordem | Por que nessa posição |
|---|---|---|---|---|
| 1 | `changes` | Sempre | `actions/checkout`; dois `dorny/paths-filter`; um script Node que calcula as saídas | Decide o que precisa rodar. Saídas: `code` (bool), lista JSON de serviços com *image inputs* alterados e lista JSON de serviços com *runtime inputs* alterados |
| 2 | `version-check` | Só em PR, quando a lista de *image inputs* não está vazia | `git fetch` da base; para cada serviço, compara a versão do `package.json` com `git show origin/<base>:services/<svc>/package.json` | É a verificação mais barata e não depende de instalar nada. Falha com uma mensagem que nomeia cada serviço alterado sem versão maior |
| 3 | `quality` | Quando `code` é verdadeiro | `setup-node` com `.nvmrc` e cache do npm; `npm ci`; `npm run lint`; `npm run typecheck` | Erros de lint e de tipo são os mais baratos de detectar |
| 4 | `test` | Depois de `quality` | `npm ci`; `npm run build`; `npm run test:coverage`; envia `coverage/` como artefato | Os testes rodam antes do Sonar porque **o Sonar não executa testes**: ele lê `coverage/lcov.info` |
| 5 | `sonar` | Depois de `test` | checkout com histórico completo (`fetch-depth: 0`, para o blame e o código novo); baixa o artefato de cobertura; `SonarSource/sonarqube-scan-action@v8` com `sonar.qualitygate.wait=true`; resumo do quality gate | Projeto único no SonarQube Cloud, com o mesmo escopo dos passos P3 e P7 (`sonar-project.properties`). Não é uma verificação obrigatória |
| 6 | `e2e` | Depois de `test` (ou se só compose, infra ou e2e mudaram), quando a lista de *runtime inputs* não está vazia | Dois jobs com os mesmos passos, `e2e (ubuntu-24.04)` e `e2e (ubuntu-24.04-arm)`: `docker compose up -d --build --wait`; espera o `/api/health` do Grafana; `npm ci`; `npm run test:e2e`; sempre salva `docker compose ps` e `docker stats --no-stream` (e os logs, se falhar); sempre termina com `docker compose down -v` | É a implantação efêmera. Sobe a stack inteira, não só os serviços alterados, porque o fluxo atravessa os quatro serviços |
| 7 | `publish` | Só em push na `main`; depois de `test` e `e2e` (que podem ter sido pulados, mas nunca falhado) | Matriz dos quatro serviços: lê a versão; login no GHCR; `docker buildx imagetools inspect` da tag da versão; se não existe, QEMU + Buildx + `docker/build-push-action` para `linux/amd64,linux/arm64` com cache do GitHub Actions e tags `:<versão>`, `:latest` e `:sha-<curto>`; resumo em tabela | O e2e vem antes do publish para que **nenhuma imagem seja publicada sem que a stack tenha subido e passado nos testes** |
| 8 | `release` | Só em tag `v*` | Login no GHCR; confere que a versão atual de cada serviço tem imagem; `gh release create --generate-notes`, a menos que a release já exista | Garante que a release aponta para imagens que existem |

### 2.1 Jobs pulados e verificações obrigatórias

O GitHub conta um job pulado como aprovado nas verificações obrigatórias. Por isso, todo job que vem depois de um job condicional usa `!cancelled()` e confere explicitamente o resultado de cada dependência. Por exemplo, o `e2e` só roda se `quality` e `test` terminaram com `success` ou `skipped`. Se `quality` falhar, `test` é pulado, mas o `e2e` também confere `quality` e não roda. Assim, um job pulado nunca deixa passar um que falhou. O `publish` segue a mesma regra para `quality`, `test` e os dois `e2e`.

**Por que dois jobs `e2e` em vez de uma matriz:** quando um job com matriz é pulado, o GitHub não expande a matriz e reporta uma única verificação chamada `e2e`. As verificações obrigatórias `e2e (ubuntu-24.04)` e `e2e (ubuntu-24.04-arm)` nunca apareciam, e um PR só de documentação ficava bloqueado esperando por elas. Isso aconteceu com o PR #4. Os dois jobs têm nomes fixos, então reportam com esses nomes mesmo quando são pulados. Eles compartilham a condição e os passos por âncoras YAML (`&e2e-if`, `&e2e-steps`).

### 2.2 Concorrência e permissões

- **Concorrência:** um grupo por workflow e ref. Um push novo em um branch ou PR cancela a execução anterior em andamento. Na `main` e nas tags, nada é cancelado, porque cada execução pode publicar imagens ou criar uma release.
- **Permissões mínimas:** o padrão do workflow é nenhuma permissão (`permissions: {}`). Cada job pede só o que usa: `contents: read` em quase todos; `pull-requests: read` no `changes` (o paths-filter lista os arquivos do PR pela API); `packages: write` no `publish`; `contents: write` no `release`.

## 3. Detecção de mudanças

Os filtros seguem a seção 1.8 do PLANO.md:

| Filtro | Caminhos | O que dispara |
|---|---|---|
| *image inputs* de um serviço | `services/<svc>/**` menos os testes, todo `packages/*` de que o serviço depende, `package.json`, `package-lock.json`, `tsconfig.base.json` e `.dockerignore` | `version-check` e `publish` |
| *runtime inputs* | *image inputs* + `docker-compose.yml`, `infra/**`, `tests/e2e/**` e o próprio workflow | `e2e` nas duas arquiteturas |
| `code` | serviços, pacotes, testes, manifestos da raiz, `tsconfig*.json`, `biome.json`, `vitest.config.ts`, `sonar-project.properties` e o próprio workflow | `quality`, `test` e `sonar` |

**Por que os pacotes compartilhados e os manifestos da raiz entram nos filtros de cada serviço:** a imagem de um serviço é construída a partir do código dele, do `packages/otel-common` (copiado e compilado no Dockerfile) e das dependências fixadas no `package-lock.json`. Uma mudança no `otel-common`, no lockfile ou no `tsconfig.base.json` muda o conteúdo de **todas** as imagens, mesmo sem tocar em `services/`. As dependências entre workspaces são lidas do `package.json` de cada serviço (`@proto/*`), então um pacote novo entra sem editar o workflow.

Os testes ficam fora dos *image inputs* porque não entram na imagem (`.dockerignore` e `exclude` do `tsconfig`): mudar só um teste não exige versão nova. Em `workflow_dispatch` e em tags `v*`, tudo é tratado como alterado.

O frontend não tem imagem (roda no host). Ele só participa do filtro `code`.

## 4. Versionamento e publicação

- Cada workspace tem sua própria versão SemVer no `package.json`. A imagem de um serviço é marcada com a versão **desse serviço**.
- **Regra:** um PR que altera os *image inputs* de um serviço precisa incrementar a versão dele: *patch* em refatorações e correções, *minor* em comportamento novo, *major* em mudança incompatível. O `version-check` compara cada serviço alterado com a versão na base do PR e falha se alguma não for maior.
- **Publicação só de versões novas:** o `publish` verifica no registro se `:<versão>` já existe, em vez de comparar commits. Com isso:
  - cada versão publicada é **rastreável e imutável**: `:1.0.1` sempre aponta para a mesma imagem, com os labels OCI de origem, commit (`revision`) e versão;
  - o job é idempotente: reexecuções e *squash merges* não publicam nada duas vezes;
  - `:latest` é um **ponteiro móvel** que só anda na `main`, e `:sha-<curto>` liga a imagem ao commit que a gerou.
- Mudanças que não tocam *image inputs* (documentação, compose, dashboards) não precisam de nova versão.

## 5. Por que `npm ci`

`npm ci` instala exatamente o que está no `package-lock.json`, apaga o `node_modules` anterior e falha se o lockfile e o `package.json` divergirem. A instalação é **reproduzível**: o CI testa as mesmas versões que vão para a imagem. A instalação acontece **em cada ambiente** (runner amd64, runner arm64, cada estágio de cada Dockerfile), nunca copiando `node_modules` de uma máquina para outra, como exige o `CLAUDE.md`. Assim, as dependências nativas opcionais (por exemplo, o binário do Biome) correspondem à arquitetura da máquina. O lockfile guarda essas dependências para todas as plataformas.

## 6. Duas arquiteturas e imagens multi-arch

O projeto precisa rodar no MacBook Neo (arm64) e no Linux/WSL2 (x86_64). Por isso:

- o `e2e` roda em `ubuntu-24.04` (amd64) e em `ubuntu-24.04-arm` (arm64), e cada runner compila as imagens na sua arquitetura nativa, sem `platform` fixo no Compose nem nos Dockerfiles;
- o `publish` gera um manifesto multi-arquitetura (`linux/amd64` e `linux/arm64`, com QEMU para a arquitetura não nativa). O `docker compose pull` no Mac baixa a variante arm64, e no PC, a amd64. A lista `platforms` do build-push-action é o conjunto de alvos do build, não uma fixação de plataforma.

O teste no runner arm64 não substitui o teste no MacBook Neo, que tem 8 GB e roda Docker em uma VM. Mudanças de Docker, dependências e memória continuam exigindo o teste no Mac.

## 7. Ferramentas adicionadas neste PR

| Ferramenta | Uso | Observação |
|---|---|---|
| **Biome** 2.6 (`biome.json`) | Lint (`npm run lint`) | O typescript-eslint **não roda com o TypeScript 7** do projeto: a versão 8.74 declara `typescript >=4.8.4 <6.1.0` como dependência *peer* e, forçada, recusa executar ("typescript-eslint does not support TS 7.0"). O TypeScript 7 é o compilador nativo e não expõe mais a API JavaScript de que o typescript-eslint depende. O Biome não depende dessa API. Usamos as regras recomendadas, o domínio `react` no frontend (regras de hooks) e `noRestrictedImports` para a regra do `CLAUDE.md`: `services/*/src/instrumentation.ts` e `packages/otel-common/src/index.ts` não podem importar `fastify`, `pino` nem `@proto/otel-common/logger`. A regra `useLiteralKeys` foi desligada, porque `process.env['X']` é a convenção do código. |
| **Vitest** 5 + `@vitest/coverage-v8` (`vitest.config.ts`) | Testes unitários (`npm test`, `npm run test:coverage`) e e2e (`npm run test:e2e`) | Dois projetos: `unit` (`**/*.test.ts` ao lado do código, `pool: 'forks'`, um processo por arquivo) e `e2e` (`tests/e2e/**`, só via `test:e2e`, um arquivo por vez). Cobertura em `coverage/`, com relatórios `text` e `lcov` |
| `tsconfig.test.json` | Verificação de tipos dos testes | Os testes ficam fora do `tsconfig` de cada pacote (não vão para `dist`), mas o `npm run typecheck` também os verifica |
| `sonar-project.properties` | Escopo do Sonar | O escopo "a partir do PR #1" da seção 1.6 do PLANO.md |

**Achados do lint na v1.0.0:** 3 erros `a11y/useButtonType` no `App.tsx` (botões sem `type`), corrigidos com `type="button"`, sem mudança de comportamento, porque nenhum deles está dentro de um formulário. Restam 2 avisos informativos, que não falham o gate: uma concatenação de string no `external-provider` (`useTemplate`) e uma inicialização com `undefined` no `api.ts` do frontend (`noUselessUndefinedInitialization`). Nenhum achado exigiu refatoração.

## 8. Testes

### 8.1 Seam de teste (mudança habilitadora)

Na v1.0.0, cada serviço cria o app Fastify e chama `listen()` numa porta fixa no topo do módulo, então nada podia ser testado no mesmo processo (TD-17). Este PR faz a **menor mudança possível** para criar uma seam de teste, e ela **não é uma das refatorações do item 5**:

- a porta vem de `process.env.PORT`, com o valor de hoje como padrão (3001 a 3004). A escolha fica em uma função pura do pacote compartilhado, `listenPort(process.env['PORT'], <porta>)` em `@proto/otel-common`, testada nos dois ramos (com e sem `PORT`). Assim, o ramo do valor padrão é coberto sem que um teste precise abrir a porta real;
- o `src/index.ts` exporta a instância do Fastify (`export const app`).

O comportamento em produção não muda: mesma porta, mesma inicialização, instrumentação carregada com `--import`. Os quatro serviços passam para a versão **1.0.1**, porque seus *image inputs* mudaram.

### 8.2 Testes unitários (23 testes, menos de 1 s)

Cada `src/index.test.ts` define `PORT=0`, aponta a URL do serviço seguinte para um servidor HTTP de teste (`node:http`, sem dependência nova), importa `./index.js` dinamicamente e usa `app.inject()`.

| Serviço | Casos |
|---|---|
| api-gateway | `/health`; 401 sem `x-api-key`; requisição repassada ao stub com corpo e cenário; 429 na 21ª requisição em um segundo, com janela separada por chave |
| core-business | `/health`; 400 para `agentType` desconhecido, sem chamar o adapter; 201 com a conta de créditos (`ceil(tokensUsed / 10)`: 95 tokens → 10 créditos, saldo 1000 → 990); 502 sem cobrança quando o adapter responde erro; reset dos créditos |
| agent-adapter | `/health`; 200 com o payload traduzido; retry depois de um 429, com `x-attempt` 1 e 2; 500 sem retry → 502; 400 para corpo inválido |
| otel-common | `listenPort`: sem `PORT` ou com `PORT` vazio usa a porta padrão; com `PORT` usa o valor, inclusive 0 |
| external-provider | `/health`; cenários `normal`, `agent_error`, `rate_limit` (429 na tentativa 1, 200 na 2) e `timeout` (504); 400 para corpo inválido. Verificam formato e status, não os valores aleatórios |

Nenhum teste espera um timeout real. No `external-provider`, o `setTimeout` é simulado (`vi.useFakeTimers`) e o relógio avança até a resposta, então as latências de 250 a 2900 ms não custam tempo. O único atraso real é o intervalo de 200 ms entre as tentativas do adapter. O teste da duração do cenário `timeout` (4 a 7 s) fica no e2e.

### 8.3 Testes e2e de caracterização (11 testes, cerca de 15 s)

Rodam contra a stack no ar (`tests/e2e/`, URLs por `GATEWAY_URL` e `GRAFANA_URL`, padrão `localhost`) e fixam o comportamento da v1.0.0, que as refatorações precisam preservar sem alterar os testes:

- gateway: 401 sem `x-api-key`; 25 requisições em menos de 1 s produzem alguns 429;
- créditos zerados antes da suíte (`POST /api/credits/reset`);
- `normal` → 201 COMPLETED, `creditsConsumed > 0` e saldo reduzido exatamente nesse valor;
- `rate_limit` → 201 COMPLETED;
- `timeout` → 502 FAILED em 4 a 7 s, sem cobrança;
- `agent_error` → 502 FAILED com `creditsConsumed` 0;
- `agentType` desconhecido → 400 com o corpo exato `{ error: "Unknown agentType 'poet'", traceId }`;
- histórico em `GET /api/jobs` na ordem em que os jobs rodaram (o 400 não entra, comportamento do TD-12);
- **telemetria** (regra de verificação do `CLAUDE.md`): pelo proxy de datasources do Grafana (UIDs do Tempo e do Loki descobertos em `/api/datasources`), com até 60 s de espera:
  - o trace de um job `normal` tem spans de api-gateway, core-business, agent-adapter e external-provider;
  - o trace de um job `rate_limit` tem o evento `retrying_external_agent` em `call-external-agent`;
  - os logs do core-business no Loki para esse trace trazem `trace_id` e `span_id`.

## 9. Implantação: `npm run deploy`

- `docker-compose.yml`: os quatro serviços Node ganharam `image: ghcr.io/isilmel/observabilidade-<svc>:${<SVC>_VERSION:-${APP_VERSION:-latest}}` e mantiveram o `build:`. O `npm run stack` continua compilando localmente.
- `scripts/stack.sh deploy [versão]` (ou `npm run deploy -- <versão>`): `ensure_docker`; `APP_VERSION` recebe a versão (padrão `latest`); `docker compose pull` dos quatro serviços Node; `docker compose up -d --no-build --wait`; as mesmas esperas de saúde do `up`; e a imagem que cada serviço está rodando. O `status` também mostra a tag da imagem de cada container.
- O CI nunca edita o `stack.sh`. A versão é escolhida quando o script roda.

## 10. Verificação local

| Verificação | WSL2 (x86_64) | MacBook Neo (arm64) |
|---|---|---|
| `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` | ok | não realizado |
| `npm run stack:backend` com as mudanças de Compose e lockfile | ok, seis containers saudáveis, imagens com os nomes do GHCR | não realizado |
| `npm run test:e2e` contra a stack compilada localmente | 11/11 em cerca de 15 s | não realizado |
| Imagens sem arquivos de teste (`find /app -name '*.test.*'`) | ok | — |
| `npm run deploy -- 1.0.1` (imagens publicadas, sem build) + `npm run test:e2e` | ok: as imagens locais foram apagadas, o deploy baixou as quatro imagens `:1.0.1` do GHCR, os seis containers ficaram saudáveis e o e2e passou (11/11) | não realizado |

**Limitação:** este passo **não foi testado no MacBook Neo**, o alvo obrigatório do `CLAUDE.md`. A arquitetura arm64 foi coberta só pelo runner `ubuntu-24.04-arm` do CI (stack compilada e e2e) e pelas imagens multi-arch publicadas. Esse runner não reproduz o limite de 8 GB nem a VM do Docker do Mac. O teste no Mac (`npm run stack:backend` + `npm run test:e2e` e `npm run deploy -- 1.0.1` + `npm run test:e2e`) continua necessário antes de considerar as mudanças de Docker e dependências validadas para o alvo.

## 11. Execuções da pipeline

| Execução | Evento | Resultado |
|---|---|---|
| [46747816720](https://github.com/IsilmeL/observabilidade/actions/runs/46747816720) | push (primeiro commit do workflow) | changes, quality, test, e2e amd64 e e2e arm64 passaram; `sonar` falhou no quality gate (ver abaixo) |
| [46748781041](https://github.com/IsilmeL/observabilidade/actions/runs/46748781041), [job version-check](https://github.com/IsilmeL/observabilidade/actions/runs/46748781041/job/143005982477) | pull_request, commit `cd737a1` (demonstração: `external-provider` voltou para 1.0.0) | **`version-check` falhou**: "These services changed without a higher version: external-provider (1.0.0 -> 1.0.0)" |
| [46749005228](https://github.com/IsilmeL/observabilidade/actions/runs/46749005228), [job version-check](https://github.com/IsilmeL/observabilidade/actions/runs/46749005228/job/143006918669) | pull_request, commit `c6e7745` (1.0.1 restaurada) | **`version-check` passou**; quality, test, e2e amd64 e e2e arm64 passaram; `sonar` falhou no quality gate |

**Quality gate do SonarQube Cloud neste PR:** nas primeiras execuções, o gate da organização ("Sonar way for Agentic AI") falhou só pela cobertura do código novo: **70,6%, abaixo de 80%**. As partes novas sem cobertura eram:

- o ramo do valor padrão em `process.env['PORT'] ?? '<porta>'` nos quatro serviços (4 condições): os testes sempre definem `PORT=0`, e cobrir o padrão exigiria abrir a porta real durante o teste;
- a linha com `type="button"` no `App.tsx`: o frontend não tem testes.

**Correção:** a escolha da porta passou para a função `listenPort` em `@proto/otel-common`, com testes unitários dos dois ramos. Os serviços apenas a chamam, sem ramo próprio. Com isso, a cobertura do código novo sobe para cerca de 94%, e a única linha nova sem cobertura é a do `App.tsx`. O gate não foi alterado.

### 11.1 Primeira execução na `main` (merge do PR #3)

[Execução 46753586940](https://github.com/IsilmeL/observabilidade/actions/runs/46753586940), commit `d479073`: changes, quality, test, sonar, e2e amd64, e2e arm64 e os quatro `publish` passaram. O `version-check` e o `release` foram pulados, como esperado em um push na `main`.

| Imagem | Tags publicadas | Plataformas |
|---|---|---|
| `ghcr.io/isilmel/observabilidade-api-gateway` | `1.0.1`, `latest`, `sha-d479073` | linux/amd64, linux/arm64 |
| `ghcr.io/isilmel/observabilidade-core-business` | `1.0.1`, `latest`, `sha-d479073` | linux/amd64, linux/arm64 |
| `ghcr.io/isilmel/observabilidade-agent-adapter` | `1.0.1`, `latest`, `sha-d479073` | linux/amd64, linux/arm64 |
| `ghcr.io/isilmel/observabilidade-external-provider` | `1.0.1`, `latest`, `sha-d479073` | linux/amd64, linux/arm64 |

As três tags de cada serviço apontam para o mesmo digest (verificado com `docker buildx imagetools inspect`). Cada manifesto também traz as atestações de build do Buildx, que aparecem como plataforma `unknown/unknown`. Os pacotes herdaram a visibilidade pública do repositório, então o `npm run deploy` funciona sem `docker login`.

### 11.2 Proteção da `main`

Um ruleset do repositório ("Protection", alvo `~DEFAULT_BRANCH`) passou a exigir na `main`:

- pull request, sem aprovação obrigatória;
- as verificações `quality`, `test`, `version-check`, `e2e (ubuntu-24.04)` e `e2e (ubuntu-24.04-arm)`, sem exigir que o branch esteja atualizado;
- bloqueio da exclusão do branch.

O `sonar` não é obrigatório. O dono do repositório está na lista de bypass, o equivalente a `enforce_admins: false`.
