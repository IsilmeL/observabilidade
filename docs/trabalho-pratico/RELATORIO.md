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

_A preencher no passo P3._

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
