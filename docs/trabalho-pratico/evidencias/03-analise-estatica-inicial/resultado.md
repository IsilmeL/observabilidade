# Análise estática inicial (v1.0.0) com SonarQube Cloud

Item 3 do trabalho: medir a versão 1.0.0 com uma ferramenta de análise estática e identificar seus code smells e sua dívida técnica. Esta é a linha de base que o passo P7 vai comparar com a v2.0.0.

- Projeto no SonarQube Cloud: <https://sonarcloud.io/project/overview?id=IsilmeL_observabilidade>
- Análise oficial: `07e475dc-dd32-4462-90a3-e09a84f36730`, de 01/12/2026 às 20:55:36 UTC, versão `1.0.0` ([project-analyses-search.json](raw/project-analyses-search.json), [ce-task.json](raw/ce-task.json))
- Comando executado: [comando-scanner.sh](comando-scanner.sh)

## 1. Ferramenta e motivo da escolha

Usamos o **SonarQube Cloud** (sonarcloud.io) com o scanner oficial `@sonar/scan`, chamado via `npx`. Escolhemos essa ferramenta por cinco motivos:

1. **Gratuita para repositórios públicos**, o caso do nosso repositório.
2. **Mede o que o item 3 pede:** aponta code smells e estima a dívida técnica em minutos. Também atribui notas (A a E) de manutenibilidade, confiabilidade e segurança, e mede duplicação, complexidade ciclomática e cognitiva e cobertura de testes.
3. **Guarda o histórico de análises por versão.** Com o *new code* definido como *Previous version*, o P7 compara a v1.0.0 com a v2.0.0 na própria ferramenta (aba *New Code* e gráfico de atividade).
4. **Comenta nos PRs** e aplica um *quality gate*, o que integra a análise à pipeline do item 4 e a cada refatoração do item 5.
5. **Tem uma Web API**, com a qual exportamos os números brutos para JSON. Assim, o relatório não depende de capturas de tela.

## 2. Escopo exato

| Item | Valor |
|---|---|
| Código analisado | tag `v1.0.0`, commit `41903e51080c434661a762086486c372fdb87f84`, confirmado com `git describe --exact-match` → `v1.0.0` |
| Onde | `git worktree` da tag fora do repositório, porque a `main` já tinha commits de documentação depois da tag. Nenhum arquivo foi adicionado ao repositório para a análise. |
| Dependências | `npm ci --ignore-scripts` na worktree, para que o analisador TypeScript resolva os tipos |
| `sonar.sources` | `packages,services` |
| `sonar.exclusions` | `**/node_modules/**,**/dist/**,**/coverage/**,**/*.test.ts,**/*.test.tsx,**/*.tsbuildinfo` |
| Demais propriedades | `sonar.projectVersion=1.0.0`, `sonar.sourceEncoding=UTF-8`, organização `isilmel`, chave `IsilmeL_observabilidade`. Todas foram passadas com `-D`, sem `sonar-project.properties`. |
| Fora do escopo | `docker-compose.yml`, `infra/` (collector e Grafana), `scripts/`, `docs/` e os arquivos de configuração da raiz |
| Arquivos analisados | 27: 15 TypeScript/TSX, 4 Dockerfiles, 6 `tsconfig.json`, 1 HTML e 1 CSS |
| Modo da organização | **Standard Experience** (modo clássico). As métricas pedidas existem com as chaves clássicas, e as notas `software_quality_*_rating` do modo MQR não existem para o projeto. Por isso não exportamos os equivalentes `software_quality_*`. |
| Análise | CI-based, com *Automatic Analysis* desligada |

### 2.1 Perfil de qualidade

O perfil padrão da organização para TypeScript e JavaScript é o **"Sonar way core"**. Ele tem 251 regras de TypeScript, mas só 56 de code smell, e não inclui a regra de complexidade cognitiva (S3776). Na primeira análise da v1.0.0 com esse perfil (`518e93a0-d6c3-4495-8209-0a047a86b1c2`, 20:47 UTC), o resultado foi **0 code smells, 0 min de dívida e 0% de duplicação**. As únicas ocorrências foram as 11 vulnerabilidades descritas abaixo. Os dados dessa análise estão em [raw/perfil-sonar-way-core/](raw/perfil-sonar-way-core/).

Como o item 3 trata justamente de code smells e dívida técnica, trocamos o perfil do projeto, para `ts` e `js`, para o perfil nativo **"Sonar way extended"** (309 regras de TypeScript, 108 de code smell, incluindo S3776) e repetimos a análise sobre o mesmo commit. Essa é a **análise oficial** desta linha de base. Os perfis de Docker, CSS e demais linguagens continuam no "Sonar way core" ([qualityprofiles-search.json](raw/qualityprofiles-search.json)).

**Para o P7 e os PRs:** a comparação só é justa com o mesmo perfil. O projeto continua configurado com "Sonar way extended", e o P7 deve conferir que ele não mudou.

## 3. Métricas (análise oficial)

Fonte: [measures-component.json](raw/measures-component.json).

| Métrica | Chave | Valor |
|---|---|---|
| Linhas de código | `ncloc` | 1.220 |
| Arquivos | `files` | 27 |
| Funções | `functions` | 68 |
| Complexidade ciclomática | `complexity` | 164 |
| Complexidade cognitiva | `cognitive_complexity` | 107 |
| Code smells | `code_smells` | 14 |
| Dívida técnica (code smells) | `sqale_index` | 70 min |
| Razão de dívida | `sqale_debt_ratio` | 0,2% |
| Nota de manutenibilidade | `sqale_rating` | A (1.0) |
| Bugs | `bugs` | 0 |
| Nota de confiabilidade | `reliability_rating` | A (1.0) |
| Vulnerabilidades | `vulnerabilities` | 11 |
| Nota de segurança | `security_rating` | **C** (3.0) |
| Security hotspots | `security_hotspots` | 0 |
| Linhas duplicadas | `duplicated_lines` | 0 |
| Densidade de duplicação | `duplicated_lines_density` | 0,0% |
| Blocos duplicados | `duplicated_blocks` | 0 |
| Cobertura de testes | `coverage` | **0,0%** |

**A cobertura é 0% porque o projeto não tem nenhum teste automatizado na v1.0.0.** Não há arquivos de teste, framework de testes nem relatório LCOV. Além disso, cada serviço cria o app Fastify e chama `listen()` no topo do módulo, o que impede testes unitários. Os testes e a cobertura entram a partir do PR #1 (item 4).

A estimativa de esforço do Sonar soma **400 min** nas 25 ocorrências abertas: 70 min de code smells, que formam o `sqale_index`, e 330 min de correção das vulnerabilidades, que o Sonar não soma à dívida de manutenibilidade.

O *quality gate* da organização passou (`OK`). As condições dele valem só para código novo ([qualitygates-project-status.json](raw/qualitygates-project-status.json)).

## 4. Ocorrências agrupadas por regra

Fonte: [issues-search-p1.json](raw/issues-search-p1.json). Há 25 ocorrências abertas, todas em uma página (`ps=500`).

| Regra | Descrição | Tipo | Severidade | Qtde | Arquivos (linha) | Esforço total |
|---|---|---|---|---|---|---|
| `typescript:S7503` | *Async functions should use async features*: função `async` sem `await` | Code smell | Minor | 10 | `agent-adapter/src/index.ts` (52, 56); `api-gateway/src/index.ts` (37, 89); `core-business/src/index.ts` (70, 74, 76, 78); `external-provider/src/index.ts` (25, 29) | 50 min |
| `typescript:S6772` | *Spacing between inline elements should be explicit*: texto e elemento JSX em linhas diferentes, sem espaço explícito | Code smell | Major | 4 | `frontend/src/App.tsx` (153, 158, 166, 175) | 20 min |
| `docker:S6505` | *Unrestricted JavaScript package manager scripts should not be executed during installation*: `npm ci` sem `--ignore-scripts` | Vulnerabilidade | Major | 8 | `Dockerfile` de `agent-adapter`, `api-gateway`, `core-business` e `external-provider` (linhas 10 e 23 de cada) | 240 min |
| `typescript:S5332` | *Clear-text protocols should not be used*: URL `http://` | Vulnerabilidade | Minor | 3 | `agent-adapter/src/index.ts` (7); `api-gateway/src/index.ts` (8); `core-business/src/index.ts` (8) | 90 min |

Todas as ocorrências de `services/*/src/index.ts` (S7503 e S5332) estão nos quatro arquivos de entrada dos serviços, nos trechos de boilerplate repetidos entre eles: o hook `onRequest`, a rota `/health` e a URL padrão do serviço seguinte.

## 5. Arquivos com maior complexidade cognitiva e maior dívida

Fonte: [measures-component-tree.json](raw/measures-component-tree.json), com `qualifiers=FIL`.

### 5.1 Por complexidade cognitiva

| # | Arquivo | Cognitiva | Ciclomática | ncloc | Code smells | Dívida |
|---|---|---|---|---|---|---|
| 1 | `services/core-business/src/index.ts` | 25 | 25 | 174 | 4 | 20 min |
| 2 | `services/api-gateway/src/index.ts` | 19 | 28 | 82 | 2 | 10 min |
| 3 | `services/frontend/src/App.tsx` | 19 | 45 | 269 | 4 | 20 min |
| 4 | `services/agent-adapter/src/index.ts` | 17 | 15 | 135 | 2 | 10 min |
| 5 | `services/frontend/src/api.ts` | 13 | 21 | 79 | 0 | 0 |
| 6 | `services/external-provider/src/index.ts` | 7 | 15 | 70 | 2 | 10 min |
| 7 | `packages/otel-common/src/index.ts` | 6 | 11 | 81 | 0 | 0 |

Nenhuma função passa do limite da regra S3776 (complexidade cognitiva 15 por função), então ela não gerou ocorrências. A complexidade se concentra nos arquivos de entrada dos serviços, em que toda a lógica de negócio fica dentro dos handlers das rotas. O `core-business` é o mais complexo: orquestração do job, créditos e histórico no mesmo arquivo. No frontend, o `App.tsx` tem a maior complexidade ciclomática do projeto (45): um único componente concentra formulário, teste de carga e tabela de jobs.

### 5.2 Por dívida técnica

| # | Arquivo | Dívida | Code smells |
|---|---|---|---|
| 1 | `services/core-business/src/index.ts` | 20 min | 4 × S7503 |
| 1 | `services/frontend/src/App.tsx` | 20 min | 4 × S6772 |
| 3 | `services/agent-adapter/src/index.ts` | 10 min | 2 × S7503 |
| 3 | `services/api-gateway/src/index.ts` | 10 min | 2 × S7503 |
| 3 | `services/external-provider/src/index.ts` | 10 min | 2 × S7503 |

Os demais 22 arquivos têm dívida zero.

## 6. Security hotspots

**0 hotspots** ([hotspots-search.json](raw/hotspots-search.json)). Isso não quer dizer que o projeto não tenha pontos sensíveis, e há três razões para o resultado:

- Os pontos sensíveis conhecidos ficam **fora do escopo** da análise. O socket do Docker e o usuário root do collector estão em `docker-compose.yml`, e o Grafana roda com o admin anônimo padrão da imagem `grafana/otel-lgtm`, configurado pelo compose e por `infra/`. A linha de base analisa só `packages` e `services`, e o P7 usa o mesmo escopo.
- Nos perfis nativos disponíveis para a organização, nenhuma regra TypeScript ativa é do tipo *security hotspot*. Regras que antes geravam hotspots, como a S2245 (gerador pseudoaleatório), aparecem agora como regras de vulnerabilidade que só disparam em contexto de segurança.
- O `Math.random()` do `external-provider` (`src/index.ts`, linha 16) **não foi apontado**. A regra S2245 está ativa, mas o valor só sorteia a latência simulada, que não é um contexto de segurança.

## 7. Dívida real, decisões intencionais e falsos positivos

| Achado | Classificação | Justificativa |
|---|---|---|
| S7503 nos hooks `onRequest` (4 ocorrências, uma por serviço) | **Falso positivo** | No Fastify, um hook ou é `async` ou recebe o callback `done`. Remover o `async` sem adicionar o `done` deixaria a requisição pendurada. |
| S7503 nas rotas `/health`, `GET /jobs` e `POST /credits/reset` (6 ocorrências) | **Dívida real, cosmética** | O Fastify aceita handlers síncronos que retornam o valor, e o `async` sem `await` só cria uma Promise desnecessária. O esforço é baixo, mas o achado aponta uma dívida maior que o Sonar não mede: o mesmo trecho (hook, `/health`, criação do app e `listen()`) está copiado nos quatro serviços. |
| S6772 em `App.tsx` (4 ocorrências) | **Falso positivo** | O espaço entre o texto e o campo é explícito no CSS: `label { display: flex; flex-direction: column; gap: 4px; }` em `styles.css`. O JSX não depende de espaço em branco. |
| S6505: `npm ci` sem `--ignore-scripts` nos Dockerfiles (8 ocorrências) | **Dívida real, de segurança (baixa)** | Um script de instalação malicioso de uma dependência rodaria durante o build da imagem. O risco é reduzido pelo `package-lock.json` com hashes de integridade, mas a correção é barata: usar `--ignore-scripts` e confirmar que nenhuma dependência precisa de script de instalação. As mesmas linhas se repetem nos quatro Dockerfiles, que são quase idênticos: é outra duplicação que a métrica de duplicação do Sonar não registra. |
| S5332: URLs padrão `http://` entre serviços (3 ocorrências) | **Intencional** | São os nomes dos serviços na rede interna do Docker Compose (`http://core-business:3002` etc.), sobrescrevíveis por variável de ambiente. O protótipo roda localmente, sem TLS entre containers. As regras do projeto adotam a mesma convenção para o endpoint OTLP (`http://` indica conexão sem TLS). |
| Grafana com admin anônimo | **Intencional, fora do escopo** | Comportamento padrão da imagem `grafana/otel-lgtm`, documentado no README ("Grafana allows anonymous admin access") como limitação de um ambiente local de demonstração. O Sonar não analisou o compose nem `infra/`. |
| Socket do Docker montado no collector, com usuário root | **Intencional, fora do escopo** | Necessário para o receiver `docker_stats` (métricas dos containers). O próprio `docker-compose.yml` registra o risco ("acceptable for a local prototype only"). |
| `Math.random()` no simulador | **Não apontado, corretamente** | Sorteia latência e cenários de um provedor simulado. Não protege nenhum segredo. |
| Duplicação 0% | **Subestimada** | O boilerplate repetido entre os serviços (hook `onRequest`, `/health`, criação do app, `listen()`, constantes de porta e URL) está em blocos menores que o tamanho mínimo do detector de duplicação, e a duplicação entre os Dockerfiles também não aparece na métrica. A duplicação existe, mas o Sonar não a mede. |
| Cobertura 0% | **Dívida real (dívida de teste)** | Não há testes, e a estrutura dos serviços (app e `listen()` no topo do módulo, lógica nos handlers) impede testes unitários. |

**Síntese.** Pelas notas do Sonar, a v1.0.0 é limpa: manutenibilidade A, 0,2% de dívida e nenhum bug. A dívida real que a ferramenta encontra é pequena: 6 S7503 cosméticos (30 min), 8 S6505 nos Dockerfiles e a cobertura zero. A maior parte da dívida do projeto é de **projeto e de teste**, e uma ferramenta de regras locais não a enxerga: lógica de negócio nos handlers, boilerplate copiado em quatro serviços, Dockerfiles quase idênticos e ausência de pontos de extensão para testes. Por isso o item 2, a leitura de código com Stepwise Abstraction, complementa esta análise.

## 8. Mapeamento para o registro de dívida técnica

Mapeamento de cada achado real do Sonar para o registro produzido no item 2, [divida-tecnica.md](../02-leitura-de-codigo/divida-tecnica.md). "Novo" indica um achado que o registro não contém. Os falsos positivos e as decisões intencionais da seção 7 não entram. O registro não foi alterado.

| Achado do Sonar | Onde | Item TD | Observação |
|---|---|---|---|
| S7503 na rota `/health` (4 ocorrências) | `agent-adapter` 56, `api-gateway` 89, `core-business` 74, `external-provider` 29 | **TD-18** | Sintoma do boilerplate copiado nos quatro serviços. Tratado em R1. |
| S7503 em `GET /jobs` e `POST /credits/reset` (2 ocorrências) | `core-business` 76 e 78 | **novo** | Cosmético: o `async` sem `await` em handlers síncronos não está no registro. As duas rotas acessam o estado global de TD-02 e serão tocadas em R3. |
| S6505: `npm ci` sem `--ignore-scripts` (8 ocorrências) | linhas 10 e 23 dos quatro Dockerfiles | **novo** | Dívida de segurança na configuração do build. O TD-22 trata da duplicação desses Dockerfiles, não desse risco. Se R8 for feita, a correção vale para os quatro de uma vez. |
| Cobertura 0% | projeto inteiro | **TD-24** e **TD-17** | TD-24: não há testes. TD-17: os serviços não têm ponto de extensão para testes unitários. Tratados no PR #1 (P4). |
| Maior complexidade cognitiva: `core-business/src/index.ts` (25) | handler `POST /jobs` | **TD-01** | O Sonar não abre ocorrência (nenhuma função passa de 15), mas o arquivo lidera a métrica. Tratado em R2. |
| Complexidade cognitiva de `agent-adapter/src/index.ts` (17) | laço de retry | **TD-15** | Tratado em R4. |
| Maior complexidade ciclomática: `frontend/src/App.tsx` (45) | componente único | **TD-23** | Tratado em R9 (opcional). |
| Duplicação real não medida (0% no Sonar) | boilerplate dos serviços e Dockerfiles | **TD-18** e **TD-22** | A ferramenta não detecta. Só a leitura de código registra essa duplicação. |

O registro tem 27 itens. Só 7 deles (TD-01, TD-15, TD-17, TD-18, TD-22, TD-23 e TD-24) têm um sinal correspondente no Sonar, e mesmo assim, na maioria dos casos, por uma métrica e não por uma ocorrência. Os demais itens são dívida de projeto, de comportamento e de documentação, que a análise estática não enxerga: por exemplo, a condição de corrida entre a checagem de saldo e a cobrança (TD-03), os spans com nomes enganosos (TD-04 e TD-05) e a lista de tipos de agente espalhada por três lugares (TD-09). Por outro lado, o Sonar trouxe 2 achados novos para o registro: o `async` sem `await` em duas rotas e o `npm ci` sem `--ignore-scripts`.

## 9. Arquivos brutos

| Arquivo | Endpoint da Web API |
|---|---|
| [measures-component.json](raw/measures-component.json) | `api/measures/component` (18 métricas) |
| [measures-component-tree.json](raw/measures-component-tree.json) | `api/measures/component_tree?qualifiers=FIL` |
| [issues-search-p1.json](raw/issues-search-p1.json) | `api/issues/search?resolved=false` (página única, 25 ocorrências) |
| [hotspots-search.json](raw/hotspots-search.json) | `api/hotspots/search` |
| [project-analyses-search.json](raw/project-analyses-search.json) | `api/project_analyses/search` |
| [qualityprofiles-search.json](raw/qualityprofiles-search.json) | `api/qualityprofiles/search` (perfis do projeto) |
| [qualitygates-project-status.json](raw/qualitygates-project-status.json) | `api/qualitygates/project_status` |
| [ce-task.json](raw/ce-task.json) | `api/ce/task` (processamento da análise oficial) |
| [perfil-sonar-way-core/](raw/perfil-sonar-way-core/) | Os cinco primeiros endpoints, na análise com o perfil padrão "Sonar way core" |

No `issues-search`, o campo `author` (e-mail do autor do commit, vindo do `git blame`) foi substituído por `<redacted>`. Nenhum outro campo foi alterado.

O histórico do projeto tem ainda uma análise sem versão (`927122ab…`, 20:18 UTC), anterior a este passo, provavelmente a análise automática feita na importação do projeto, antes de a *Automatic Analysis* ser desligada. Ela não faz parte desta linha de base.
