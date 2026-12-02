# Relatório do Trabalho Prático: Implantação e Entrega de Software


## 1. Versão inicial (1.0.0)

### 1.1 O sistema

O **Agent Portal** é um protótipo de sistema distribuído que executa "jobs" de agentes de IA, instrumentado de ponta a ponta com **OpenTelemetry**. Cada requisição pode ser acompanhada do navegador até o provedor externo, em **traces**, **logs** e **métricas** no Grafana. Os serviços simulam limites de taxa, timeouts e erros do agente, para que retries e falhas apareçam na telemetria.

O projeto roda em um **MacBook de 8 GB (arm64)**, com limites rígidos de memória em todos os containers, e também em Linux/WSL2 (x86_64).

### 1.2 Arquitetura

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
    COL -- "OTLP/gRPC" --> LGTM
```

| Componente | Papel |
|---|---|
| **api-gateway** | Verifica a API key, aplica rate limit (20 req/s por chave) e CORS, e encaminha ao core-business |
| **core-business** | Orquestra o job: validação, verificação de créditos, chamada ao adapter, liquidação dos créditos e histórico dos últimos 50 jobs |
| **agent-adapter** | Camada anticorrupção: traduz o job para o contrato do provedor e faz uma nova tentativa em 429 ou 504 |
| **external-provider** | API de agente simulada, com latência aleatória e cenários de falha |
| **frontend** | Painel para enviar jobs, rodar teste de carga e copiar trace IDs (roda no host, fora do Docker) |
| **@proto/otel-common** | Pacote compartilhado: `initTelemetry`, carregado com `node --import`, e o logger pino |

**Tecnologias:** Node.js 24, TypeScript estrito (ESM), npm workspaces, Fastify 5, Vite + React 19, OpenTelemetry JS SDK, OpenTelemetry Collector e `grafana/otel-lgtm`. A stack sobe com um comando: `npm run stack` (`scripts/stack.sh`).

**Observabilidade entregue:** traces distribuídos com spans de negócio e eventos de retry; logs pino com `trace_id` e `span_id`; métricas de negócio e de infraestrutura; três dashboards provisionados (Job Inspector, SRE Overview e Infrastructure).

### 1.3 Publicação, versão e verificação

- Repositório: <https://github.com/IsilmeL/observabilidade>
- Tag: [`v1.0.0`](https://github.com/IsilmeL/observabilidade/tree/v1.0.0) (anotada, commit `41903e5`)
- Release: <https://github.com/IsilmeL/observabilidade/releases/tag/v1.0.0>
- Todos os workspaces foram fixados na versão `1.0.0`. A partir daqui, cada serviço evolui com sua própria versão SemVer (ver seção 4).

Antes da tag, a versão foi verificada em execução: build e tipos sem erros, os seis containers saudáveis, os quatro cenários com o comportamento documentado (201, 201, 502, 502), o trace de um job atravessando os quatro serviços e os logs do `core-business` com `trace_id` e `span_id`. Essa verificação foi feita no WSL2 (x86_64). A execução no MacBook Neo foi validada em 30/11/2026. Detalhes em [evidencias/01-versao-1.0.0/verificacao-execucao.md](evidencias/01-versao-1.0.0/verificacao-execucao.md).

**Limitações conhecidas (ponto de partida do trabalho):** não há testes automatizados (cobertura 0%), linter nem pipeline de CI/CD. A lógica de negócio fica dentro dos handlers das rotas, e cada serviço inicia o servidor no topo do módulo, o que impede testes unitários.

Os colaboradores atuais estão em [collaborators.txt](evidencias/01-versao-1.0.0/collaborators.txt).

### 1.4 Evidências

| Arquivo | Conteúdo |
|---|---|
| [git-show-v1.0.0.txt](evidencias/01-versao-1.0.0/git-show-v1.0.0.txt) | `git show --stat v1.0.0` |
| [release.json](evidencias/01-versao-1.0.0/release.json) | `gh release view v1.0.0 --json` |
| [collaborators.txt](evidencias/01-versao-1.0.0/collaborators.txt) | Colaboradores do repositório |
| [verificacao-execucao.md](evidencias/01-versao-1.0.0/verificacao-execucao.md) | Comandos, códigos de status, spans por serviço e log com `trace_id`/`span_id` |

**Figura 1.1:** página inicial do repositório, com a tag e a release v1.0.0.

![Página inicial do repositório com a tag v1.0.0](evidencias/screenshots/01-repositorio-tag.png)

**Figura 1.2:** release v1.0.0 publicada no GitHub, com as notas em pt-BR.

![Release v1.0.0](evidencias/screenshots/01-releases-v1.0.0.png)

**Figura 1.3:** colaboradores do repositório, incluindo a professora (`sofialarissa`).

![Colaboradores do repositório](evidencias/screenshots/01-colaboradores.png)

## 2. Leitura de código

### 2.1 Técnica e alvo

Aplicamos a **Abstração Passo a Passo** (*Stepwise Abstraction*; Linger, Mills & Witt, 1979), a técnica de leitura do experimento de Basili & Selby (1987). O leitor divide o código em blocos primos (sequências, condicionais, laços, `try/catch/finally` e, aqui, os callbacks de span), escreve a abstração funcional de cada bloco de dentro para fora, compõe uma especificação derivada da função inteira e a compara com a especificação pretendida. A técnica foi escolhida porque o projeto não tem testes e a especificação pretendida existe por escrito: as tabelas de serviços e cenários do README e as descrições dos cenários no RUNBOOK.

O alvo foi o ponto mais crítico do sistema, lido na tag `v1.0.0`:

- `core-business` `POST /jobs` (98 linhas): regras de aceitação do job, **cálculo e cobrança de créditos** e a origem de toda a telemetria de negócio;
- `agent-adapter` `POST /execute` (76 linhas): tradução do contrato e política de retry, das quais depende o resultado de cada job na cadeia distribuída.

### 2.2 Procedimento e resultado

Os dois handlers foram numerados e divididos em blocos primos: 38 blocos e sub-blocos, 25 no core-business (C1–C8) e 13 no adapter (A1–A3). Cada bloco recebeu sua abstração funcional, com entradas, estado lido e escrito e efeitos colaterais (HTTP, spans, métricas, logs). A especificação derivada foi comparada com 15 regras da especificação pretendida: 10 coerentes (várias com ressalvas), 2 divergentes, 2 parcialmente divergentes ou divergentes por omissão e 1 risco latente. Das 9 hipóteses iniciais, 8 foram confirmadas e 1 parcialmente; a leitura também trouxe 6 achados novos.

O procedimento completo, com as listagens numeradas, a tabela de blocos, a especificação derivada e a comparação, está em [abstracao-passo-a-passo.md](evidencias/02-leitura-de-codigo/abstracao-passo-a-passo.md).

### 2.3 Dívidas mais importantes

O registro completo tem **27 itens** (6 de prioridade alta, 9 média e 12 baixa) em [divida-tecnica.md](evidencias/02-leitura-de-codigo/divida-tecnica.md), cada um com local, tipo (Alves et al., 2016), evidência, impacto, esforço e tratamento planejado.

| ID | Dívida | Tipo | Tratamento |
|---|---|---|---|
| TD-03 | A checagem de saldo e a cobrança são separadas por um `await`, e o `Math.min` cobra menos que o custo **em silêncio**, com ou sem concorrência (saldo mínimo de 50, custo de até 85) | design | `fix/credit-reservation` após R3 |
| TD-01 | O handler `POST /jobs` é uma *Long Function* que mistura seis responsabilidades | design | R2: *Extract Function* |
| TD-02 | `balance` e `history` são estado global mutável | design | R3: *Encapsulate Variable* → *Extract Class* |
| TD-17 | Cada serviço chama `listen()` no topo do módulo: não há seam de teste | teste | PR #1 (seam mínima) e R1 |
| TD-24, TD-25, TD-26 | Não há testes, linter nem CI/CD | teste, processo | PR #1 (pipeline) |
| TD-06 | O pior caso do adapter (≈ 10,2 s) passa do timeout do core-business (10 s); o acoplamento existe só em comentários | arquitetura | R4 quantifica; `fix/timeout-budget` |
| TD-04 | O span `prepare-agent-context` faz a chamada HTTP ao adapter (*Mysterious Name*) | código | R2: *Change Function Declaration* |
| TD-08 | A resposta do adapter é usada sem validação: sem `tokensUsed`, o saldo vira `NaN` e a checagem de crédito para de funcionar | código | `fix/` após R2 |

A leitura encontrou o que a análise estática não costuma ver: regras de negócio que divergem da documentação (TD-03, TD-12, TD-13), acoplamento de timeouts entre serviços (TD-06) e um span com nome enganoso (TD-04). A seção 3 compara esses achados com os do SonarQube Cloud.

### 2.4 Evidências

O trabalho foi entregue no PR [#1](https://github.com/IsilmeL/observabilidade/pull/1), que não altera código de produção.

**Figura 2.1:** o PR na lista de pull requests do repositório.

![Lista de pull requests com o PR da leitura de código](evidencias/screenshots/02-pr-lista.png)

**Figura 2.2:** cabeçalho e descrição do PR, com os entregáveis, os 3 arquivos alterados e os principais achados.

![Cabeçalho do PR](evidencias/screenshots/02-pr-cabecalho.png)

**Figura 2.3:** final da descrição do PR e estado de mesclagem, sem conflitos com a `main`.

![Final do PR, sem conflitos](evidencias/screenshots/02-pr-sem-conflitos.png)

## 3. Análise estática inicial

### 3.1 Ferramenta e escopo

Analisamos a v1.0.0 com o **SonarQube Cloud** (scanner oficial `@sonar/scan`). Escolhemos essa ferramenta porque ela é gratuita para repositórios públicos e aponta code smells com a dívida estimada em minutos. Ela também dá notas de manutenibilidade, confiabilidade e segurança, mede duplicação, complexidade e cobertura, guarda o histórico por versão (base da comparação do item 7) e comenta nos PRs.

O código analisado é exatamente a tag `v1.0.0` (commit `41903e5`, confirmado com `git describe --exact-match`), em uma worktree fora do repositório. O escopo é `sonar.sources=packages,services`, excluindo `node_modules`, `dist`, `coverage`, testes e `*.tsbuildinfo`. Todas as propriedades foram passadas com `-D`, sem nenhum arquivo novo no repositório. O comando está em [comando-scanner.sh](evidencias/03-analise-estatica-inicial/comando-scanner.sh).

O perfil padrão da organização ("Sonar way core") não inclui a regra de complexidade cognitiva e encontrou 0 code smells. Por isso, o projeto passou a usar o perfil nativo **"Sonar way extended"** para TypeScript e JavaScript. A análise oficial (`07e475dc…`, 01/12/2026) usa esse perfil, que deve ser mantido no item 7.

### 3.2 Resultado

| Métrica | v1.0.0 |
|---|---|
| Linhas de código / arquivos / funções | 1.220 / 27 / 68 |
| Complexidade ciclomática / cognitiva | 164 / 107 |
| Code smells | 14 |
| Dívida técnica | 70 min (razão 0,2%, nota **A**) |
| Bugs | 0 (nota **A**) |
| Vulnerabilidades / hotspots | 11 / 0 (nota de segurança **C**) |
| Duplicação | 0,0% |
| Cobertura | **0,0%**, porque o projeto não tem testes |

| Regra | Tipo | Qtde | Esforço | Classificação |
|---|---|---|---|---|
| S7503: função `async` sem `await` | Code smell | 10 | 50 min | 4 falsos positivos (hooks do Fastify) e 6 cosméticos, nas rotas copiadas nos quatro serviços |
| S6772: espaçamento JSX implícito | Code smell | 4 | 20 min | Falso positivo: o espaçamento é feito pelo CSS |
| S6505: `npm ci` sem `--ignore-scripts` | Vulnerabilidade | 8 | 240 min | Dívida real de segurança, baixa, repetida nos quatro Dockerfiles |
| S5332: URL `http://` | Vulnerabilidade | 3 | 90 min | Intencional: rede interna do Compose, sem TLS |

Os arquivos mais complexos são os pontos de entrada dos serviços, com toda a lógica nos handlers: `core-business` (cognitiva 25), `api-gateway` (19) e `agent-adapter` (17). No frontend, o `App.tsx` tem cognitiva 19 e ciclomática 45. O admin anônimo do Grafana, o socket do Docker no collector e o `Math.random()` do simulador são decisões intencionais do protótipo; os dois primeiros ficam fora do escopo analisado.

**Leitura do resultado.** Pelas notas, a v1.0.0 é limpa, mas a ferramenta vê pouco da dívida real. O boilerplate copiado entre os serviços está em blocos menores que o mínimo do detector de duplicação, e a falta de testes e de pontos de extensão para eles não aparece como code smell. Essa dívida de projeto vem da leitura de código (seção 2). A análise completa, com os arquivos por complexidade e dívida, a classificação de cada achado e o mapeamento para o registro de dívida técnica, está em [resultado.md](evidencias/03-analise-estatica-inicial/resultado.md). Os dados brutos da Web API estão em [raw/](evidencias/03-analise-estatica-inicial/raw/).

### 3.3 Capturas de tela

**Figura 3.1:** visão geral (*Overall Code*) da v1.0.0 no SonarQube Cloud, com a versão 1.0.0 e o commit `41903e51`. O *quality gate* passou. A tela conta as ocorrências por qualidade de software afetada, por isso mostra 14 em *Reliability* apesar de não haver bugs: as 14 ocorrências de code smell (regras S7503 e S6772) também têm um impacto de confiabilidade de severidade baixa.

![Visão geral da v1.0.0 no SonarQube Cloud](evidencias/screenshots/03-sonar-overview-v1.0.0.png)

**Figura 3.2:** as 14 ocorrências de code smell abertas, com esforço total de 1h10min.

![Ocorrências filtradas por code smell](evidencias/screenshots/03-sonar-issues-code-smells.png)

**Figura 3.3:** manutenibilidade. No código total, são 14 ocorrências, 1h10min de dívida, razão de 0,2% e nota A. No gráfico, cada bolha é um arquivo, posicionado pelas linhas de código e pela dívida.

![Medidas de manutenibilidade](evidencias/screenshots/03-sonar-measures-manutenibilidade.png)

**Figura 3.4:** complexidade cognitiva por arquivo (total de 107). Os pontos de entrada dos serviços e o `App.tsx` lideram.

![Complexidade cognitiva por arquivo](evidencias/screenshots/03-sonar-measures-complexidade.png)

## 4. Pipeline de CI/CD

### 4.1 Método

Adotamos **Integração Contínua** em todo commit e todo PR, e **Entrega Contínua** (não Implantação Contínua). Cada push e cada PR passam por lint, verificação de tipos, testes unitários com cobertura, SonarQube Cloud e testes end-to-end com a aplicação inteira no ar, em amd64 e arm64. Cada merge na `main` que incrementa a versão de um serviço publica imagens multi-arquitetura testadas no GHCR, prontas para implantar.

A implantação em produção é um passo deliberado de um comando (`npm run deploy -- <versão>`), porque o alvo é um MacBook pessoal de 8 GB, sem servidor sempre ligado e sem endereço acessível pelo GitHub. Mesmo assim, cada commit é implantado automaticamente em um ambiente efêmero, o runner do job `e2e`, onde a suíte e2e roda e o ambiente é destruído no fim.

### 4.2 Jobs

```mermaid
flowchart LR
    C["changes"] --> V["version-check<br/>(PR)"]
    C --> Q["quality<br/>lint + typecheck"] --> T["test<br/>unit + cobertura"]
    T --> S["sonar"]
    T --> E["e2e<br/>amd64 + arm64"] --> P["publish<br/>(main)"]
    C --> R["release<br/>(tag v*)"]
```

| Job | O que faz |
|---|---|
| `changes` | Detecta, com `dorny/paths-filter`, se o código mudou e quais serviços tiveram *image inputs* ou *runtime inputs* alterados. Os filtros incluem o `otel-common` e os manifestos da raiz, porque eles mudam todas as imagens |
| `version-check` | Em PR, falha se um serviço alterado não tem versão maior que a da base |
| `quality` | `npm ci`, `npm run lint` (Biome), `npm run typecheck` |
| `test` | `npm run build`, `npm run test:coverage` (Vitest); a cobertura vira artefato |
| `sonar` | Análise no SonarQube Cloud com a cobertura do job anterior, que vem antes porque o Sonar não roda testes; mostra o quality gate (verificação não obrigatória) |
| `e2e` | Sobe a stack inteira com Docker Compose em `ubuntu-24.04` e `ubuntu-24.04-arm` e roda os testes e2e, incluindo a verificação de traces e logs no Grafana |
| `publish` | Na `main`, publica `:<versão>`, `:latest` e `:sha-<curto>` (amd64 + arm64) de cada serviço cuja versão ainda não tem imagem |
| `release` | Em tag `v*`, confere que as imagens existem e cria a release |

A ordem falha rápido: primeiro as verificações mais baratas; os testes antes do Sonar, que importa a cobertura deles; e o e2e antes do publish, para que nenhuma imagem seja publicada sem que a stack tenha subido e passado.

### 4.3 Ferramentas da pipeline

A pipeline é um único workflow do GitHub Actions ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)). Ele dispara em push em qualquer branch, em PR para a `main`, em tags `v*` e manualmente (`workflow_dispatch`).

| Etapa | Ferramenta | Versão | Job | Uso |
|---|---|---|---|---|
| Orquestração | **GitHub Actions** | runners `ubuntu-24.04` (amd64) e `ubuntu-24.04-arm` (arm64) | todos | Executa os jobs. O runner arm64 nativo testa a mesma arquitetura do MacBook sem emulação |
| Preparação | `actions/checkout`, `actions/setup-node` | v7 | todos | Obtém o código (histórico completo no `version-check` e no `sonar`) e instala o Node.js 24 lido do `.nvmrc` |
| Detecção de mudanças | `dorny/paths-filter` + script Node.js | v4 | `changes` | Decide se o código mudou e quais serviços têm imagem ou execução afetadas, incluindo os pacotes `@proto/*` de que cada um depende |
| Versionamento | script Node.js + SemVer por serviço | — | `version-check` | Compara a versão de cada serviço alterado com a da branch base e falha se ela não aumentou |
| Dependências | **npm** workspaces + `npm ci` | npm do Node.js 24 | `quality`, `test`, `e2e` | Instala exatamente o `package-lock.json`, igual em amd64 e arm64 |
| Lint | **Biome** | 2.6 | `quality` | Regras recomendadas, regras de hooks do React e a regra de imports restritos da instrumentação. Substitui o ESLint, que não roda com o TypeScript 7 ([pipeline.md](evidencias/04-pipeline/pipeline.md#7-ferramentas-adicionadas-neste-pr)) |
| Tipos e build | **TypeScript** (`tsc`) e **Vite** | 7.0 e 8 | `quality`, `test` | `npm run typecheck` (inclui os testes) e `npm run build` (pacotes, serviços e frontend) |
| Testes unitários | **Vitest** + `@vitest/coverage-v8` | 5.1 | `test` | `npm run test:coverage`. O `lcov.info` vira artefato (`actions/upload-artifact` v7) para o job seguinte |
| Análise estática | **SonarQube Cloud** (`SonarSource/sonarqube-scan-action`) | v8 (scanner 8.5) | `sonar` | Lê a cobertura (`actions/download-artifact` v8), analisa o escopo do `sonar-project.properties`, comenta no PR e espera o quality gate |
| Testes e2e | **Docker Compose** + Vitest (projeto `e2e`) + API HTTP do Grafana | — | `e2e` | Sobe a stack inteira compilada do commit (`docker compose up --build --wait`) e roda os 11 testes, incluindo traces no Tempo e logs com `trace_id`/`span_id` no Loki. Sempre guarda o estado e o uso de memória dos containers como artefato e, em falha, também os logs |
| Imagens | **Docker Buildx** + **QEMU** (`docker/setup-buildx-action`, `docker/setup-qemu-action`, `docker/build-push-action`) | v4, v4, v7 | `publish` | Compila um manifesto multi-arquitetura (`linux/amd64` e `linux/arm64`) por serviço, com labels OCI de versão, commit e origem |
| Registro | **GitHub Container Registry** (`ghcr.io`) + `docker/login-action` | v4 | `publish`, `release` | Guarda as tags `:<versão>`, `:latest` e `:sha-<curto>`. `docker buildx imagetools inspect` verifica se uma versão já existe antes de compilar |
| Release | **GitHub CLI** (`gh release create --generate-notes`) | — | `release` | Em tag `v*`, confere que todas as imagens existem e cria a release com as notas geradas |
| Relatórios | resumos de job (`GITHUB_STEP_SUMMARY`) | — | `changes`, `version-check`, `sonar`, `publish`, `release` | Mostram, na página da execução, os serviços afetados, as versões comparadas, o quality gate e as imagens publicadas |

Fora da pipeline, a implantação usa as mesmas imagens: `npm run deploy -- <versão>` (`scripts/stack.sh`) baixa do GHCR a versão pedida, na arquitetura da máquina, e sobe a stack com Docker Compose (seção 4.1).

### 4.4 Testes criados

- **Seam de teste** (mudança habilitadora, não uma refatoração do item 5): cada serviço lê a porta de `PORT` (função `listenPort` do pacote compartilhado), com o valor atual como padrão, e exporta o app Fastify. Os quatro serviços foram para a versão 1.0.1.
- **23 testes unitários** (menos de 1 s), um arquivo por serviço e um para o pacote compartilhado, com `app.inject()` e um servidor HTTP de teste no lugar do serviço seguinte.
- **11 testes e2e de caracterização** (cerca de 15 s), que fixam o comportamento da v1.0.0: autenticação, rate limit, os quatro cenários, a conta de créditos, o corpo exato do erro 400 e a telemetria (trace pelos quatro serviços, evento de retry e logs com `trace_id` e `span_id`).
- **Lint com Biome:** o typescript-eslint não roda com o TypeScript 7 do projeto. Uma regra de imports restritos garante que `instrumentation.ts` e o pacote de telemetria não importem `fastify` nem `pino`.

O detalhamento de cada job, da detecção de mudanças, do versionamento e dos testes está em [pipeline.md](evidencias/04-pipeline/pipeline.md).

### 4.5 Execuções

As execuções da pipeline neste PR e na `main` estão listadas em [pipeline.md](evidencias/04-pipeline/pipeline.md#11-execuções-da-pipeline).

### 4.6 Capturas de tela

**Figura 4.1:** execução da pipeline no PR, com o grafo dos jobs e a saída do job `changes`. Os quatro serviços tiveram *image inputs* e *runtime inputs* alterados. O `release` e o `publish` foram pulados porque o evento é um PR. Nessa execução, o `sonar` falhou no quality gate (cobertura do código novo de 70,6%, abaixo de 80%). A falha foi corrigida em seguida com testes do ramo do valor padrão da porta (ver [pipeline.md](evidencias/04-pipeline/pipeline.md#11-execuções-da-pipeline)).

![Grafo dos jobs e saída do changes](evidencias/screenshots/04-pipeline-grafo-jobs.png)

**Figura 4.2:** resumos dos jobs na mesma execução: o `version-check` comparando cada serviço com a `main` (1.0.0 → 1.0.1), os 20 testes unitários e o resultado do quality gate.

![Resumos do version-check, dos testes e do Sonar](evidencias/screenshots/04-resumos-version-check-test-sonar.png)

**Figura 4.3:** o `version-check` falhando na demonstração, um commit que voltou o `external-provider` para 1.0.0 sem mudar o código alterado.

![version-check falhando](evidencias/screenshots/04-version-check-falha.png)

**Figura 4.4:** o `version-check` passando depois de a versão 1.0.1 ser restaurada.

![version-check passando](evidencias/screenshots/04-version-check-sucesso.png)

**Figura 4.5:** job `test`, com os 20 testes unitários e o relatório de cobertura. Cada serviço backend tem entre 84% e 94% das linhas cobertas, e o frontend continua sem testes.

![Testes unitários e cobertura](evidencias/screenshots/04-testes-unitarios-cobertura.png)

**Figura 4.6:** job `e2e` no runner amd64 (`ubuntu-24.04`): a stack inteira compilada deste commit e os 11 testes e2e, incluindo os 3 de telemetria.

![e2e em amd64](evidencias/screenshots/04-e2e-amd64.png)

**Figura 4.7:** job `publish (agent-adapter)` na primeira execução na `main`. A versão 1.0.1 não existia no GHCR (`EXISTS: false`), então a imagem foi compilada para amd64 e arm64 e publicada.

![Job publish na main](evidencias/screenshots/04-publish-resumo.png)

**Figura 4.8:** pacote `observabilidade-core-business` no GHCR, com as tags `1.0.1`, `latest` e `sha-d479073` na mesma versão. Os digests sem tag são as imagens de cada arquitetura e suas atestações.

![Tags do pacote no GHCR](evidencias/screenshots/04-packages-tags.png)

**Limitação:** as mudanças de Docker e dependências deste passo foram testadas no WSL2 (x86_64) e nos runners amd64 e arm64 do CI, mas **não no MacBook Neo**.

## 5. Refatorações

_A preencher nos passos P5 (uma linha por PR de refatoração)._

| PR | Técnica | Smell | TD | Testes | Cobertura | CI | Sonar |
|---|---|---|---|---|---|---|---|
| R1 ([evidência](evidencias/05-refatoracoes/R1-service-kit.md)), [PR #6](https://github.com/IsilmeL/observabilidade/pull/6) | *Extract Function* + *Move Function* (novo pacote `service-kit`); construção separada do início (`buildApp` + `startService`) | *Duplicated Code* (boilerplate e leitura de header nos 4 serviços); sem seam de teste | TD-11, TD-17, TD-18 | 23 → 53 unitários (30 novos, incluindo 17 de caracterização de header); e2e 11/11 sem alteração | linhas 57,8% → 56,5% (descobertas 160 → 162, 3 delas nas URLs padrão mantidas iguais às da `main`); `service-kit` 100% | verde após uma correção: a 1ª execução reprovou no quality gate (3 × S5332 em linhas reescritas) | gate aprovado; código novo: 87,9% de cobertura, 0,0% de duplicação, 0 vulnerabilidades, 5 *code smells* S7503 (eram 12 na `main`) |
| R4 ([evidência](evidencias/05-refatoracoes/R4-retry-policy.md)), [PR #9](https://github.com/IsilmeL/observabilidade/pull/9) | *Extract Function* (`callProviderWithRetry`, em módulo próprio) + *Introduce Parameter Object* (`RetryPolicy`; `fetch`, `sleep` e `onRetry` como parâmetros) + *Replace Nested Conditional with Guard Clauses* | *Long Function* com condicionais aninhadas (laço de 44 linhas no handler) | TD-15, TD-06 (parcial), TD-14 (parcial) | 53 → 75 unitários (22 novos: 12 de caracterização, HTTP e telemetria, e 10 da função extraída, sem rede nem espera); e2e sem alteração | linhas 56,5% → 58,0% (descobertas 162 → 158); `app.ts` e `provider-retry.ts` do agent-adapter 100% | verde na primeira execução (e2e amd64 e arm64) | gate aprovado; código novo: 100% de cobertura, 0,0% de duplicação, 0 issues novas |
| R2 ([evidência](evidencias/05-refatoracoes/R2-decompose-jobs-handler.md)), [PR #8](https://github.com/IsilmeL/observabilidade/pull/8) | *Extract Function* (`validateJob`, `callAgentAdapter`, `settleCredits`, `recordOutcome`, `creditCost`) + *Change Function Declaration* (span `prepare-agent-context` → `call-agent-adapter`) | *Long Function* (handler de 97 → 25 linhas); *Mysterious Name* | TD-01, TD-04, TD-16 (parcial) | 53 → 69 unitários (16 novos, incluindo 14 de caracterização: HTTP e telemetria); e2e com uma linha alterada, o nome do span renomeado | linhas 56,5% → 57,8% (descobertas 162 → 159); `app.ts` do core-business 100% | verde após uma correção: o `version-check` exigiu incrementar os quatro serviços, porque o lockfile mudou | gate aprovado; código novo: 98,6% de cobertura, 0,0% de duplicação, 0 issues novas |
| R3 ([evidência](evidencias/05-refatoracoes/R3-credit-ledger.md)), [PR #10](https://github.com/IsilmeL/observabilidade/pull/10) | *Encapsulate Variable* → *Extract Class* (`CreditLedger`, `JobHistory`, injetados por `buildApp` deps) | *Global Data* e *Mutable Data* (`balance` e `history` no módulo, alterados por três rotas) | TD-02 (prepara o `fix/` de TD-03) | 91 → 107 unitários (16 novos: 7 do ledger, 4 do histórico, 5 pela nova seam); e2e sem alteração | linhas 59,3% → 60,7% (descobertas 155 → 155); `app.ts`, `credit-ledger.ts` e `job-history.ts` do core-business 100% | verde na primeira execução (e2e amd64 e arm64) | gate aprovado; código novo: 97,6% de cobertura, 0,0% de duplicação, 0 issues novas |

**Figura 5.1:** checks do PR #6 (R1) no merge, todos aprovados.

![Checks do PR #6 no merge](evidencias/screenshots/05-R1-checks.png)

**Figura 5.2:** comentário do SonarQube Cloud no PR #6 (R1), com o quality gate aprovado.

![Comentário do SonarQube Cloud no PR #6](evidencias/screenshots/05-R1-sonar-comentario.png)

## 6. Execução da pipeline em cada PR

_A preencher no passo P6._

## 7. Análise estática final e evolução

_A preencher no passo P7._

## 8. Versão 2.0.0

_A preencher no passo P8._

## 9. Conclusão

_A preencher no passo P9._
