# Relatório do Trabalho Prático: Implantação e Entrega de Software

## Capa

_A preencher no passo P9: universidade, instituto, curso, disciplina, semestre, integrantes do grupo, URL do repositório e tags v1.0.0 e v2.0.0._

## Sumário das entregas

_A preencher no passo P9: tabela que relaciona cada item do enunciado ao que foi entregue e onde está a evidência._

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

**Acesso da professora:** a professora tem acesso ao repositório como colaboradora (conta `sofialarissa`, permissão *write*), além de o repositório ser público. Os colaboradores atuais estão em [collaborators.txt](evidencias/01-versao-1.0.0/collaborators.txt).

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

_A preencher no passo P2._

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

_A preencher no passo P4._

## 5. Refatorações

_A preencher nos passos P5 (uma linha por PR de refatoração)._

| PR | Técnica | Smell | TD | Testes | Cobertura | CI | Sonar |
|---|---|---|---|---|---|---|---|

## 6. Execução da pipeline em cada PR

_A preencher no passo P6._

## 7. Análise estática final e evolução

_A preencher no passo P7._

## 8. Versão 2.0.0

_A preencher no passo P8._

## 9. Conclusão

_A preencher no passo P9._
