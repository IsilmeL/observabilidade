# Trabalho Prático: execution plan and prompts

Course: Implantação e Entrega de Software, 2026/2, UFG (Prof. Sofia Costa Paiva).
Project: Agent Portal observability prototype, `github.com/IsilmeL/observabilidade`.

Each prompt in section 3 is meant to be pasted into a **fresh Claude Code session** opened at the repository root. They all rely on sections 1 and 2 of this file, so keep it on `main` where every teammate can pull it.

Before you start, fill in these placeholders:

| Placeholder | Value |
|---|---|
| `<PROFESSOR_GITHUB_USER>` | the professor's GitHub username |
| `<SONAR_ORG>` | SonarQube Cloud organization key (section 2) |
| `<SONAR_PROJECT_KEY>` | SonarQube Cloud project key, probably `IsilmeL_observabilidade` |
| Pessoa A / B / C | the three group members |

---

## 0. The plan in one page

**Starting point (v1.0.0).** The system works and is cleanly written, but it has no tests, no linter and no CI. All the business logic lives inside Fastify route handlers, and every service builds its app and calls `listen()` at the top level of its module, so nothing can be unit tested. The same boilerplate is copied into all four services.

**How the eight items fit together:**

1. Commit the pending work, tag it **v1.0.0** and publish a release. This is the baseline everything else is compared against.
2. Read the most critical flow (job orchestration and credits in `core-business`, plus the retry in `agent-adapter`) with **Stepwise Abstraction**. This finds design and test debt that a tool cannot see, recorded in a **technical debt register** (TD-01, TD-02…).
3. Measure v1.0.0 with **SonarQube Cloud**: code smells, debt in minutes, ratings, duplication, complexity, coverage (0%).
4. Build a **GitHub Actions** pipeline that runs on every commit: lint → typecheck → unit tests + coverage → Sonar → **bring the whole stack up** with Docker Compose on x86_64 and arm64 runners and run end-to-end tests (including a check that traces and logs reach Grafana) → publish multi-arch images to GHCR on `main`. The method is **Continuous Delivery**; section 3, P4 has the justification.
5. Refactor in **small PRs, one Fowler technique each**. Every PR names its technique and the TD items it addresses, and adds unit tests through the seam it creates. The e2e suite from step 4 is the safety net that shows behavior was preserved.
6. Item 6 happens automatically: the pipeline has a `pull_request` trigger, and branch protection requires it to pass. P6 only collects the evidence.
7. Run Sonar again **with the same scope** and compare v1.0.0 with v2.0.0. Close the TD register.
8. Tag **v2.0.0**. The pipeline publishes `:2.0.0` images and the release, and we deploy them on the MacBook (the production target).

| Prompt | Assignment item | Needs | Suggested owner | Output |
|---|---|---|---|---|
| P1 | 1. GitHub + tag 1.0.0 | none | A | tag, release, report skeleton |
| P2 | 2. Code reading | P1 | B | reading write-up + TD register |
| P3 | 3. Static analysis | P1 + Sonar setup (section 2) | A | baseline metrics |
| P4 | 4. CI/CD (and starts 6) | P1 | A | PR #1: pipeline, lint, tests, e2e, delivery |
| P5-R1 to R9 | 5. Refactoring (and 6) | PR #1 merged | A / B / C | one PR per refactoring |
| P6 | 6. Pipeline on every PR | refactorings merged | anyone | execution table |
| P7 | 7. Static analysis again | P6 | anyone | before/after comparison |
| P8 | 8. Tag 2.0.0 | P7 | A | tag, release, images, deploy |
| P9 | Deliverable | everything | all | `RELATORIO.md` + PDF |

```
P1 ──┬── P2 (B) ───────────────────────────────────────┐
     ├── P3 (A, after the Sonar setup) ──┐             │
     └── P4 (A) ── PR #1 merged ─────────┴── R1 ───────┼── R2 → R3       (B, core-business)
         (C can start R1 in parallel and rebase)       ├── R4, R5        (C, adapter, provider)
                                                       └── R6, R8        (A, gateway, Dockerfiles)
                                   R7 (after R2–R5) → P6 → P7 → P8 → P9
```

---

## 1. Conventions (every prompt relies on these)

### 1.1 Paths

```
docs/trabalho-pratico/
├── PLANO.md                          this file
├── RELATORIO.md                      the report, filled in section by section
└── evidencias/
    ├── 01-versao-1.0.0/
    ├── 02-leitura-de-codigo/         abstracao-passo-a-passo.md, divida-tecnica.md
    ├── 03-analise-estatica-inicial/  resultado.md, raw/*.json
    ├── 04-pipeline/                  pipeline.md
    ├── 05-refatoracoes/              R1-<slug>.md, R2-<slug>.md…
    ├── 06-pipeline-nos-prs/          execucoes.md, raw/*.json
    ├── 07-analise-estatica-final/    comparacao.md, raw/*.json
    ├── 08-versao-2.0.0/
    └── screenshots/                  NN-description.png (taken by people, see section 4)
```

P1 creates `RELATORIO.md` with every section heading already in place. Each prompt then replaces **only its own section**, so parallel branches don't conflict.

### 1.2 Language

- Report, evidence files, PR titles and descriptions, and release notes are in **pt-BR**, because the professor reads them.
- Commit messages are in English, in the imperative style of the existing history.
- Code, identifiers and code comments stay in English, as they are today.

### 1.3 Branches, PRs and merging

- After P4 merges, every change goes through a PR, docs included. The pipeline runs on every PR.
- Branch names: `ci/pipeline`, `refactor/r<n>-<slug>`, `docs/<slug>`, `fix/<slug>`.
- PR title for refactorings: `refactor(<scope>): <Técnica do catálogo> — <o quê> [TD-xx]`.
- The PR template (`.github/pull_request_template.md`, created in P4) has these sections:
  1. Técnica de refatoração aplicada, with its name in Fowler's catalog and a link to refactoring.com/catalog
  2. Code smell e dívida técnica tratada (TD-xx)
  3. O que mudou (antes → depois)
  4. Como o comportamento preservado foi verificado
  5. Testes adicionados e cobertura
  6. Checklist do CLAUDE.md: `tsc --noEmit`, lint, testes, e2e com telemetria, testado no MacBook Neo (quando houver mudança de Docker ou dependências)
  7. Evidências: link da execução do CI e resultado do SonarQube Cloud no PR
- **Claude never merges.** A person merges after taking the screenshots: *Squash and merge*, then delete the branch.
- Spread PR authorship across the three members (each opens their PRs from their own account), so everyone's contribution shows on GitHub.

### 1.4 Project rules that matter most here (from CLAUDE.md)

- Node 24, ESM, strict TypeScript, relative imports with `.js`. Run `tsc --noEmit` (`npm run typecheck`) after editing each package.
- `services/*/src/instrumentation.ts` and `packages/otel-common/src/index.ts` must never import `fastify` or `pino`, directly or indirectly. A new package that uses Fastify must never be imported by them.
- Any change to code that creates spans, metrics or logs must be checked at runtime: traces cross the four services, and logs carry `trace_id` and `span_id`. The e2e suite from P4 automates this check.
- Any change to Docker, Compose, dependencies or memory must be tested on the **MacBook Neo** with `npm run stack:backend` + `npm run test:e2e`. The PR must say where it was tested.
- Do not pin `platform` in Compose or Dockerfiles. Install with `npm ci`, and never copy `node_modules` between machines.

### 1.5 Refactoring rules (apply to every P5 prompt)

1. One refactoring per branch and PR, branched from an up-to-date `main`.
2. **Behavior-preserving.** A refactoring changes structure, not behavior, and the e2e suite must keep passing *unchanged*. If you find a bug, don't fix it in the refactoring PR: add it to the TD register and propose a separate `fix/` PR.
3. Before touching code, make sure tests pin the behavior you are changing (characterization tests). Once the refactoring creates a seam, add unit tests through it.
4. Name the technique as Fowler's catalog does (*Refactoring*, 2nd ed.), along with the smell it removes, and cite the TD IDs.
5. Keep span names, span attributes, metric names and labels, and log messages identical, because the Grafana dashboards depend on them. The only exception is a rename the PR states explicitly, with the dashboards and docs updated in the same PR.
6. Local gate before pushing: `npm ci` (if dependencies changed), `npm run lint`, `npm run typecheck`, `npm run test:coverage`, `npm run build`. If Docker files or dependencies changed, also run `npm run stack:backend` + `npm run test:e2e` on the Mac.
7. Push, open the PR from the template with the label `refactoring`, and run `gh pr checks --watch`. Fix the code until every check passes. Then read SonarQube Cloud's comment on the PR and report its new issues, coverage and duplication on new code, and quality gate result.
8. Commit the evidence **in the same PR**:
   - `evidencias/05-refatoracoes/R<n>-<slug>.md` (pt-BR): technique, smell, TD items, short before/after excerpts, `git diff --stat main...HEAD`, tests added, coverage, CI run URL, Sonar result.
   - Update the item's status and PR link in `divida-tecnica.md`.
   - Add a row to the table in RELATORIO.md section 5.
9. Stop when the PR is green and tell the person what to screenshot. Do not merge.

### 1.6 SonarQube Cloud scope (identical in P3 and P7)

A fair comparison needs the same scope both times. The only additions after the baseline are tests and coverage, which did not exist in v1.0.0.

```properties
# Baseline (P3): passed with -D on the command line, no file in the repository
sonar.host.url=https://sonarcloud.io
sonar.organization=<SONAR_ORG>
sonar.projectKey=<SONAR_PROJECT_KEY>
sonar.projectName=observabilidade
sonar.projectVersion=1.0.0
sonar.sources=packages,services
sonar.exclusions=**/node_modules/**,**/dist/**,**/coverage/**,**/*.test.ts,**/*.test.tsx,**/*.tsbuildinfo
sonar.sourceEncoding=UTF-8

# From PR #1 on: sonar-project.properties in the repository, same values as above except:
sonar.projectVersion=2.0.0
sonar.tests=packages,services,tests
sonar.test.inclusions=**/*.test.ts,**/*.test.tsx,tests/**
sonar.javascript.lcov.reportPaths=coverage/lcov.info
```

With the new code definition set to **Previous version**, every analysis after the baseline carries version `2.0.0`. Sonar's *New Code* tab then shows exactly "everything since 1.0.0", which is itself evidence for item 7.

### 1.7 Secrets

- `SONAR_TOKEN` goes in a `.env` file at the repository root. The file is already in `.gitignore`.
- Prompts load the token with `set -a; . ./.env; set +a` in the same command that uses it, and never print it. Never paste it into the chat.
- The pipeline reads it from the repository secret `SONAR_TOKEN` (section 2).

---

## 2. Steps only a person can do

| When | Step |
|---|---|
| Before P1 | Confirm the professor's GitHub username. Today the collaborators are `IsilmeL`, `isadoutor` and `sofialarissa`. The repository is public, so read access is already there, but an invite makes it explicit. |
| Before P3 | **SonarQube Cloud setup:** (1) go to sonarcloud.io and log in with GitHub as `IsilmeL`; (2) create an organization by importing from GitHub, install the SonarQube Cloud app for the repository, and choose the Free plan; (3) Analyze new project → `observabilidade`, with new code set to **Previous version**; (4) in the project, Administration → Analysis Method: **turn off Automatic Analysis**, because we use CI-based analysis to import coverage; (5) My Account → Security: generate a token and write `SONAR_TOKEN=<token>` into `.env`; (6) run `gh secret set SONAR_TOKEN` in a terminal and paste the token at its prompt; (7) copy the organization and project keys into the placeholders at the top of this file. |
| After PR #1 merges | Approve branch protection on `main` (P4 asks first). |
| After the first pipeline run on `main` | GitHub → Packages: change each `observabilidade-*` package's visibility to **Public** so `npm run deploy` works without `docker login`. Alternatively, log in with `docker login ghcr.io`. |
| Throughout | Take the screenshots in section 4 **before** merging each PR. Merge PRs yourselves. Read and edit the generated text, since you will be presenting it. |

---

## 3. Prompts

### P1 · Item 1: freeze and tag v1.0.0

```text
Read CLAUDE.md and docs/trabalho-pratico/PLANO.md (sections 1 and 2), then do item 1 of the course assignment: freeze the current prototype as version 1.0.0.

1. Run git status and git diff. The pending changes (CLAUDE.md, README.md, RUNBOOK.md, docker-compose.yml, infra/otel-collector-config.yaml, package.json, scripts/stack.sh, .claude/skills/stack/) belong to the first version. Summarize them for me in one paragraph. Leave docs/trabalho-pratico/ out of this commit. Make sure nothing secret is staged (.env, .claude/settings.local.json).
2. Check that this version works before freezing it: npm ci, npm run typecheck, npm run build, then npm run stack:backend. Submit one job per scenario (normal, rate_limit, timeout, agent_error) to http://localhost:3001/api/jobs with x-api-key: dev-key. Using Grafana's HTTP API on :3000, confirm that a normal job's trace has spans from api-gateway, core-business, agent-adapter and external-provider, and that core-business logs for that trace carry trace_id and span_id. If anything fails, stop and tell me.
3. Commit the pending changes in one commit and push main.
4. Create the annotated tag v1.0.0 with the message "Versão 1.0.0 — protótipo inicial (baseline do trabalho prático)" and push it. Create the GitHub Release v1.0.0 with gh release create. Write its notes in pt-BR, covering what the version contains (architecture, services, dashboards) and its known limitations (no tests, no linter, no CI).
5. List collaborators with gh api repos/IsilmeL/observabilidade/collaborators. If <PROFESSOR_GITHUB_USER> is not listed, ask me before inviting them with read (pull) permission.
6. Create docs/trabalho-pratico/RELATORIO.md (pt-BR) with this skeleton, each section holding a placeholder line: Capa; Sumário das entregas; 1. Versão inicial (1.0.0); 2. Leitura de código; 3. Análise estática inicial; 4. Pipeline de CI/CD; 5. Refatorações (with an empty table: PR | Técnica | Smell | TD | Testes | Cobertura | CI | Sonar); 6. Execução da pipeline em cada PR; 7. Análise estática final e evolução; 8. Versão 2.0.0; 9. Conclusão. Fill in section 1: what the system is (summarize the README), its architecture, links to the tag and release, and placeholders for this step's screenshots (PLANO.md section 4).
7. Save evidence to docs/trabalho-pratico/evidencias/01-versao-1.0.0/:
   - git-show-v1.0.0.txt (output of git show --stat v1.0.0)
   - release.json (output of gh release view v1.0.0 --json)
   - collaborators.txt
   - verificacao-execucao.md with step 2's commands, status codes, spans per service and one sample log line showing trace_id and span_id
8. Commit docs/trabalho-pratico/ (PLANO.md, RELATORIO.md, evidencias/) as "Add course project plan and v1.0.0 evidence" and push main, so my teammates can pull the plan.
```

### P2 · Item 2: code reading with Stepwise Abstraction

```text
Read CLAUDE.md and docs/trabalho-pratico/PLANO.md section 1, then do item 2 of the assignment: apply a code reading technique to a crucial part of the project and identify technical debt. This step changes no production code. Read the v1.0.0 code; if main has moved on, use git show v1.0.0:<path>.

Technique: Stepwise Abstraction (Linger, Mills & Witt, 1979; the code reading technique in Basili & Selby's 1987 experiment).
Target, which is the only business logic in the system:
- services/core-business/src/index.ts, handler POST /jobs (validation, credits, the call to the adapter, settlement, history, metrics);
- services/agent-adapter/src/index.ts, handler POST /execute (translation and retry), because the job's outcome depends on it.
Justify in the write-up why this part is the crucial one: business rules, credits (billing), the distributed call chain, and the source of the business telemetry.

Carry out the procedure and record every step:
1. Number the lines of each handler and split them into prime blocks: sequences, if/else, loops, try/catch/finally, span callbacks.
2. Starting with the innermost blocks, write each block's functional abstraction: what it computes, from which inputs and state, with which side effects (state changes, HTTP calls, spans, metrics, logs). Compose upward until each handler has a single abstraction.
3. Write the derived specification of the whole flow. Compare it, rule by rule, with the intended specification: the README's service table and test scenario table, and the scenario descriptions in RUNBOOK.md.
4. Each of these becomes a technical debt item: a discrepancy, a hidden assumption, a block whose abstraction is hard to state, or knowledge that lives in a comment instead of the code.

Test at least these hypotheses. Confirm or reject each one with line references, and include nothing you cannot back with code:
- The handler is a Long Function that mixes validation, HTTP integration, billing, persistence, metrics and logging.
- balance and history are mutable module-level state. Validation and settlement are separated by an await, so concurrent jobs can all pass the MIN_BALANCE check, and Math.min then silently undercharges.
- The span named prepare-agent-context actually performs the HTTP call to the adapter.
- The timeout budget is coupled across services only through comments (gateway 12 s, core-business 10 s, adapter 2 attempts × 5 s + a 200 ms retry delay). Can the adapter's worst case exceed core-business's timeout?
- res.json() is called before res.ok is checked.
- core-business checks agentType by hand while the adapter uses a JSON-schema enum. The list of agent types exists in three places (core-business, agent-adapter, frontend api.ts). A cast (as AgentType) replaces the narrowed type.
- The four services read the x-simulate-scenario header in four different ways.
- Every service builds its app and calls listen() at module top level, so nothing can be unit tested, and there are no tests at all.
- The per-service boilerplate (the route-naming hook, /health, listen-or-exit) is duplicated in all four services.

Deliverables (pt-BR):
- docs/trabalho-pratico/evidencias/02-leitura-de-codigo/abstracao-passo-a-passo.md: the technique and why we chose it, the numbered listings, a block table (id, lines, derived abstraction), the derived specification, and its comparison with the intended one.
- docs/trabalho-pratico/evidencias/02-leitura-de-codigo/divida-tecnica.md: the technical debt register, one row per item. Columns: ID (TD-01…); local (file:lines); tipo (código, design, arquitetura, teste, documentação or infraestrutura/processo, following Alves et al. 2016); descrição; evidência; impacto; esforço (P/M/G); prioridade; tratamento planejado (the Fowler technique and the planned refactoring R1–R9 from PLANO.md section 3, or "aceita" with the reason); status (aberta). Also add process debts that are visible in the repository: no linter, no tests, no CI.
- In RELATORIO.md, replace the placeholder in section "2. Leitura de código" with a summary and the most important debts.

Work on the branch docs/leitura-de-codigo, commit, push, and open a PR titled "docs: leitura de código (abstração passo a passo) e registro de dívida técnica". If .github/workflows/ci.yml is not on main yet, say so in the PR; once PR #1 is merged, rebase onto main and push so the pipeline runs on this PR. Do not merge.
```

### P3 · Item 3: baseline static analysis (SonarQube Cloud)

```text
Read CLAUDE.md and docs/trabalho-pratico/PLANO.md sections 1, 1.6 and 1.7, then do item 3 of the assignment: analyze v1.0.0 with SonarQube Cloud and identify its code smells and technical debt. The project already exists in SonarQube Cloud (organization <SONAR_ORG>, key <SONAR_PROJECT_KEY>, Automatic Analysis turned off). The token is in .env: load it as PLANO.md section 1.7 describes and never print it.

1. Run git describe --exact-match to confirm that the analyzed code is exactly v1.0.0. If main has moved on, create a git worktree of v1.0.0 in the scratchpad directory and analyze it there. Add no files to the repository for the analysis itself.
2. Run the official scanner, npx @sonar/scan, passing every baseline property from PLANO.md section 1.6 with -D. Save the exact command to the evidence folder, with the token replaced by $SONAR_TOKEN.
3. After Sonar processes the analysis, export these through the Web API into docs/trabalho-pratico/evidencias/03-analise-estatica-inicial/raw/:
   - api/measures/component: ncloc, files, functions, complexity, cognitive_complexity, code_smells, sqale_index, sqale_debt_ratio, sqale_rating, bugs, reliability_rating, vulnerabilities, security_rating, security_hotspots, duplicated_lines, duplicated_lines_density, duplicated_blocks, coverage. If the organization uses MQR mode and some keys are missing, also fetch the software_quality_* equivalents and record which mode it is.
   - api/measures/component_tree with qualifiers=FIL: ncloc, complexity, cognitive_complexity, code_smells, sqale_index, duplicated_lines_density.
   - api/issues/search: every open issue, paginating through all pages.
   - api/hotspots/search.
   - api/project_analyses/search: the analysis key and date.
4. Write docs/trabalho-pratico/evidencias/03-analise-estatica-inicial/resultado.md (pt-BR) with:
   - the tool and why we chose it (free for public repositories; code smells plus debt in minutes, ratings, duplication and coverage; a history for comparing versions; comments on PRs);
   - the exact scope;
   - a metrics table;
   - issues grouped by rule (rule, description, severity, count, files, total effort);
   - the top files by cognitive complexity and by debt;
   - the security hotspots;
   - an analysis of which findings are real debt and which are intentional or false positives (for example, Grafana's anonymous admin, the Docker socket, Math.random in the simulator).
   Record explicitly that coverage is 0% because the project has no tests.
5. If evidencias/02-leitura-de-codigo/divida-tecnica.md exists on main, map each real Sonar finding to its TD item or mark it "novo". Put the mapping in resultado.md and leave divida-tecnica.md unchanged, so this branch does not conflict with P2.
6. In RELATORIO.md, replace the placeholder in section "3. Análise estática inicial" and list this step's screenshots (PLANO.md section 4).

Work on the branch docs/analise-estatica-inicial, commit, push and open a PR. If .github/workflows/ci.yml is not on main yet, say so in the PR; once PR #1 is merged, rebase onto main and push. Do not merge.
```

### P4 · Item 4: CI/CD pipeline (PR #1)

```text
Read CLAUDE.md and docs/trabalho-pratico/PLANO.md sections 1, 1.6 and 1.7, then do item 4 of the assignment: a GitHub Actions CI/CD pipeline that runs on every commit and every pull request, runs the tests, and brings the application up. Work on the branch ci/pipeline. This becomes PR #1.

Context: v1.0.0 has no linter, no tests and no CI. Unit tests are hard to write before refactoring, because every service builds its Fastify app and calls listen() at module top level. So the first safety net is black-box end-to-end tests against the full Docker Compose stack. Unit tests arrive with the refactoring PRs.

A. Tooling: root devDependencies, one config file each, and scripts in the root package.json.
- Lint: an ESLint flat config with typescript-eslint (recommended) and eslint-plugin-react-hooks for the frontend. First check that typescript-eslint runs with this repository's TypeScript 7. If it does not, use Biome instead and explain why. The lint gate must pass on the current code: fix trivial findings, but don't refactor; record anything bigger as a finding. Add a restricted-imports rule so that services/*/src/instrumentation.ts and packages/otel-common/src/index.ts cannot import fastify, pino or @proto/otel-common/logger (a CLAUDE.md rule).
- Tests: Vitest with @vitest/coverage-v8 at the root, with lcov and text reporters writing to coverage/. Two projects:
  - unit: **/*.test.ts files next to the source;
  - e2e: tests/e2e/**/*.test.ts, run only by npm run test:e2e, with base URLs read from environment variables that default to localhost.
  Make sure test files are neither compiled into dist nor copied into Docker images. If a pure function can be tested without changing production code, add a unit test for it now. Otherwise set passWithNoTests explicitly and say that unit tests start in R1.
- Scripts: lint, typecheck (already exists), test, test:coverage, test:e2e, build (already exists).
- sonar-project.properties with exactly the "from PR #1 on" scope in PLANO.md section 1.6.

B. E2E characterization tests in tests/e2e/. They run against the live stack and pin today's behavior:
- Gateway: 401 without x-api-key. Reset credits (POST /api/credits/reset) before the suite so tests don't depend on order.
- normal → 201 COMPLETED, creditsConsumed > 0, and the balance drops by creditsConsumed.
- rate_limit → 201 COMPLETED.
- timeout → 502 FAILED in roughly 4–7 s.
- agent_error → 502 FAILED with creditsConsumed 0.
- Unknown agentType → 400, and pin the exact response body.
- 25 requests in under a second → some 429s from the gateway.
- Telemetry (the CLAUDE.md verification rule): for the traceId returned by a normal job, poll Grafana's HTTP API for up to 60 s. Use the datasource proxy, and find the Tempo and Loki datasource UIDs through /api/datasources. Assert that:
  - the trace has spans from api-gateway, core-business, agent-adapter and external-provider;
  - the rate_limit job's trace has a retrying_external_agent event;
  - core-business's Loki logs for that trace carry trace_id and span_id. RUNBOOK.md section 6 has the label names already in use.
Run the suite locally against npm run stack:backend before pushing.

C. Workflow file .github/workflows/ci.yml
- Triggers: push to any branch, push of v* tags, pull_request to main, workflow_dispatch.
- Add a concurrency group per ref that cancels runs in progress, except on main and tags. Give each job the minimum permissions it needs.
- Jobs, in this order, cheapest checks first so the pipeline fails fast:
  1. quality: checkout; setup-node with node-version-file .nvmrc and the npm cache; npm ci; npm run lint; npm run typecheck.
  2. test (needs quality): npm ci, npm run build, npm run test:coverage. Upload coverage/ as an artifact.
  3. sonar (needs test): checkout with fetch-depth 0, download the coverage artifact, run SonarSource/sonarqube-scan-action (latest major) with secrets.SONAR_TOKEN. Wait for the quality gate and show its status, but don't make this job a required check.
  4. e2e, the ephemeral deployment (needs test): a matrix on runs-on [ubuntu-24.04, ubuntu-24.04-arm], so both target architectures are brought up on every commit (CLAUDE.md portability rules). Steps: docker compose up -d --build --wait, wait for Grafana's /api/health, npm ci, npm run test:e2e. Always upload docker compose ps and docker stats --no-stream as artifacts, plus docker compose logs when the job fails. Always finish with docker compose down -v.
  5. publish, the continuous delivery step (needs e2e and sonar; runs only on push to main and on v* tags):
     - QEMU and Buildx; log in to ghcr.io with GITHUB_TOKEN (packages: write);
     - a matrix over the four Node services;
     - docker/metadata-action tags: sha-<short>; latest on main; 1.2.3 on a v1.2.3 tag;
     - docker/build-push-action with platforms linux/amd64,linux/arm64 and the GitHub Actions cache;
     - image names: ghcr.io/isilmel/observabilidade-<service>.
  6. release (needs publish; only on v* tags): gh release create --generate-notes, unless the release already exists.
- Pin no platform in Dockerfiles or Compose. The platforms list in build-push-action is the set of build targets, not a pin.

D. Deployment target (delivery, then a manual deploy):
- In docker-compose.yml, add image: ghcr.io/isilmel/observabilidade-<service>:${APP_VERSION:-latest} to the four Node services, and keep build: so npm run stack still builds locally.
- Add scripts/deploy.sh <version>, portable bash for macOS and Linux, which pulls those images and runs docker compose up -d --no-build. Expose it as npm run deploy.
- This is a Docker change: test npm run stack:backend on this Mac now, and the deploy itself once images exist (P8).

E. Repository extras: .github/pull_request_template.md in pt-BR with the sections listed in PLANO.md section 1.3, and README badges for the CI workflow and the SonarQube Cloud quality gate.

F. Documentation (pt-BR): write docs/trabalho-pratico/evidencias/04-pipeline/pipeline.md. It explains:
- each job and the order of its commands;
- why npm ci (a reproducible install from the lockfile, done in each environment so native optional dependencies match the machine, as CLAUDE.md requires);
- why the e2e job runs on both architectures;
- the jobs as a Mermaid diagram;
- the method we chose and why: Continuous Integration on every commit, and Continuous Delivery rather than Continuous Deployment. Every commit on main produces tested multi-arch images that are ready to deploy. The production target, though, is a personal 8 GB MacBook with no always-on server, so the deployment itself is a deliberate one-command step (npm run deploy <version>). Each commit is still deployed automatically to an ephemeral environment (the runner), where the e2e suite runs.
Then replace the placeholder in RELATORIO.md section "4. Pipeline de CI/CD".

G. Verify locally: npm ci, lint, typecheck, test, build, then stack:backend + test:e2e on this Mac. Commit in logical commits and push (the push triggers the pipeline). Open the PR from the template and run gh pr checks --watch, fixing until the checks pass. Report what the first run showed and what I should screenshot. Do not merge. After I merge, offer to set branch protection on main via gh api: require a pull request plus the quality, test and both e2e checks, with enforce_admins false. Ask me before applying it.
```

### P5 · Item 5: refactoring PRs (the pipeline runs on each one, item 6)

**Must** do R1–R4. **Should** do R5–R7. **Could** do R8–R9. Every prompt starts the same way; only the body changes.

| R | Fowler technique | Smell / debt | Scope | Depends on |
|---|---|---|---|---|
| R1 | Extract Function + Move Function (new package) | Duplicated Code, untestable startup | 4 services, `packages/service-kit`, Dockerfiles | PR #1 |
| R2 | Extract Function + Change Function Declaration (rename a span) | Long Function, Mysterious Name | core-business | R1 |
| R3 | Encapsulate Variable → Extract Class | Global Data, Mutable Data | core-business | R2 |
| R4 | Extract Function + Introduce Parameter Object + Replace Nested Conditional with Guard Clauses | Long Function, nested conditionals | agent-adapter | R1 |
| R5 | Replace Conditional with Polymorphism | Repeated conditionals | external-provider | R1 |
| R6 | Extract Class | Global Data, untested logic | api-gateway | R1 |
| R7 | Move Function / Move Field + Replace Magic Literal | Shotgun Surgery, duplicated knowledge | 3 services + frontend, `packages/contracts` | R2–R5 |
| R8 | Parameterize Function (applied to Dockerfiles) | Duplicated Code in infrastructure | Dockerfiles, Compose | R1 |
| R9 | Extract Function (custom hooks) + Extract Component | Large component | frontend `App.tsx` | R7 |

Common header for every P5 prompt:

```text
Read CLAUDE.md and docs/trabalho-pratico/PLANO.md sections 1 and 1.5 (refactoring rules), plus docs/trabalho-pratico/evidencias/02-leitura-de-codigo/divida-tecnica.md and 03-analise-estatica-inicial/resultado.md, to find the TD IDs this refactoring addresses. Pull main first. Follow the refactoring rules exactly; this PR must keep the e2e suite passing unchanged.
```

#### R1: service kit and app factory

```text
<common header>
Refactoring R1, branch refactor/r1-service-kit.
Smells: Duplicated Code. Each of the four backend services repeats the route-naming onRequest hook, the /health route and the listen-or-exit block, and reads the x-simulate-scenario header in its own way. There is also no test seam, because each index.ts builds the app and calls listen() at module top level.
Techniques: Extract Function + Move Function into a new workspace package, plus splitting construction from startup.
1. Create packages/service-kit (ESM, NodeNext, strict, built to dist like otel-common). It exports:
   - createService(serviceName): Fastify with the shared pino logger, the route-naming hook and /health;
   - startService(app, port): listens on 0.0.0.0, or logs and exits 1;
   - readHeader(request, name).
   It depends on fastify and @proto/otel-common. Extend PR #1's lint rule so instrumentation.ts cannot import it.
2. The four services disagree on header parsing today: some take the first element of an array while others accept only plain strings, and some keep empty strings while others drop them. Write unit tests that document each service's current behavior first. Then choose one semantics that keeps the e2e suite passing, and explain the choice in the PR.
3. In each service, move the routes into buildApp(deps) in src/app.ts. Make dependencies injectable where R2–R6 will need them (at least the downstream base URL). Leave index.ts as: build the app, then startService. Leave instrumentation.ts untouched, still loaded with --import.
4. Update the root build order, the four Dockerfiles (service-kit is copied and built in the build stage and copied into the runtime stage), and anything else that lists workspace packages.
5. Add unit tests through the new seam with app.inject(): /health in each service, 401 and 429 at the gateway, and the request-validation 400s.
Because the Dockerfiles change, run stack:backend + test:e2e on this Mac before opening the PR.
```

#### R2: decompose the job handler

```text
<common header>
Refactoring R2, branch refactor/r2-decompose-jobs-handler. R1 must be merged.
Smells:
- Long Function: POST /jobs in services/core-business mixes validation, the adapter call, credit settlement, history, metrics and logging.
- Mysterious Name: the span prepare-agent-context performs the HTTP call to the adapter.
Techniques:
- Extract Function: split the handler into validateJob, callAgentAdapter, settleCredits and recordOutcome (the names may change), each owning its span. The handler becomes a short sequence of calls.
- Change Function Declaration: rename the span prepare-agent-context to call-agent-adapter. Only RUNBOOK.md mentions the old name (the dashboards don't; grep again to confirm), so update RUNBOOK.md in this same PR. State the rename in the PR as the only intentional telemetry change.
Keep everything else identical: other span names and attributes, metric names and labels, log messages, and the clamp in the credit math.
Tests: inject a fake adapter through buildApp deps and cover:
- 201 COMPLETED with the credit math (ceil(tokens/10), clamped to the balance);
- 400 for an unknown agentType;
- 422 for insufficient credits (drain the balance with a fake adapter that returns many tokens);
- 502 when the adapter returns an error;
- 502 on an adapter timeout or network error;
- history capped at 50;
- GET /jobs and POST /credits/reset.
```

#### R3: credit ledger and job history

```text
<common header>
Refactoring R3, branch refactor/r3-credit-ledger. R2 must be merged.
Smells: Global Data and Mutable Data. balance and history are module-level variables changed by three routes.
Techniques: Encapsulate Variable, then Extract Class:
- CreditLedger: balance, canStart(min), charge(cost) keeping today's clamp, reset();
- JobHistory: add() with the cap of 50, list().
index.ts creates the instances and passes them through buildApp deps, so each test gets fresh ones.
Behavior stays the same, including the check-then-act race between validation and settlement (see the TD register). Do not fix the race here. In the PR, describe how the new class makes the fix small: reserve credits at validation and release them on failure. If I ask, implement that fix afterwards as a separate PR, fix/credit-reservation, labeled as a bug fix, not a refactoring.
Tests: unit tests for both classes, plus R2's handler tests switched to injected instances.
```

#### R4: retry policy in the adapter

```text
<common header>
Refactoring R4, branch refactor/r4-retry-policy. R1 must be merged.
Smells: Long Function with nested conditionals. In services/agent-adapter POST /execute, a single loop mixes HTTP, the retry policy, telemetry and mapping the response.
Techniques:
- Extract Function: move the loop into callProviderWithRetry() in its own module. It returns a result value (success | provider_failed with lastStatus | unreachable), and the handler maps that result to the HTTP response.
- Introduce Parameter Object: the policy (maxAttempts, retryable statuses, delay, per-attempt timeout) becomes a parameter object. Its collaborators (fetch, sleep, an onRetry callback) become parameters too, so tests run instantly and deterministically.
- Replace Nested Conditional with Guard Clauses inside the extracted function.
Keep these identical: span names, the retrying_external_agent event, the agent.attempts and agent.provider.status_code attributes, the retry counter, and the log messages.
Tests:
- 200 on the first try;
- 429 then 200: two attempts and one onRetry call;
- 504 twice: fails with 504 after two attempts;
- 500: no retry;
- network error: unreachable, no retry;
- the per-attempt timeout is passed to fetch.
In the PR, quantify the timeout-budget debt from the register (the adapter's worst case against core-business's 10 s timeout), but do not change any timeout in this PR.
```

#### R5: scenario strategies in the simulated provider

```text
<common header>
Refactoring R5, branch refactor/r5-scenario-strategies. R1 must be merged.
Smells: a repeated conditional chain on the scenario name in services/external-provider POST /v1/agent/run. Randomness and sleeping are hard-wired, so the logic cannot be tested.
Techniques:
- Replace Conditional with Polymorphism: a map from scenario name to a strategy (normal, rate_limit, timeout, agent_error) that receives the attempt number and returns the response. A missing or unknown scenario falls back to normal, as it does today.
- Parameterize Function: random and sleep are injected through buildApp deps.
Tests: each scenario's status and body; rate_limit succeeds on attempt 2; tokens stay within 120–850 with a seeded random; an unknown scenario behaves like normal.
```

#### R6: rate limiter in the gateway

```text
<common header>
Refactoring R6, branch refactor/r6-rate-limiter. R1 must be merged.
Smells: Global Data and logic with no tests. In services/api-gateway, the rate-limit map, the window logic and the cleanup timer live at module level.
Technique: Extract Class. Create FixedWindowRateLimiter({ limit, windowMs, now }) with isLimited(key), sweep(), and start()/stop() for the cleanup timer (keep the timer unref'd). The gateway creates one, passes it through buildApp deps, and stops it in Fastify's onClose hook.
Tests, all with an injected clock: the 21st request in a window is limited; the window resets; keys are independent; sweep() removes stale windows.
```

#### R7: shared contracts package

```text
<common header>
Refactoring R7, branch refactor/r7-shared-contracts. R2 to R5 must be merged.
Smells: Shotgun Surgery and duplicated knowledge.
- The agent types live in core-business (AGENT_TYPES), agent-adapter (the SYSTEM_INSTRUCTIONS keys) and services/frontend/src/api.ts.
- The scenarios live in external-provider and the frontend.
- JobRecord is defined in both core-business and the frontend.
- Header names are string literals in several services.
Techniques:
- Move Function / Move Field into a new package, packages/contracts. It has no runtime dependencies: constants and types only. The three services and the frontend consume it.
- Type SYSTEM_INSTRUCTIONS as Record<AgentType, string>, so adding an agent type without instructions fails to compile.
- Replace Magic Literal for the header names.
Keep the 400 response for an unknown agentType exactly as it is today (the e2e test pins it). If you move the check into the JSON-schema enum, keep the error body identical; otherwise keep the manual guard. Remove the "as AgentType" cast if the type narrowing allows it.
The frontend must resolve the package in both npm run dev and its build, and the Dockerfiles must copy it. Test on this Mac with npm run stack, including the frontend.
```

#### R8: one parameterized Dockerfile (optional)

```text
<common header>
Refactoring R8, branch refactor/r8-single-dockerfile. R1 must be merged.
Smell: Duplicated Code in infrastructure. The four Dockerfiles differ only in the service name and port.
Technique: Parameterize Function, applied to the build. Make one Dockerfile at the repository root with ARG SERVICE and ARG PORT (re-declared in the runtime stage). docker-compose.yml passes them as build args, and the pipeline's publish matrix uses the same file. Keep the multi-stage layout, npm ci, USER node, and the CMD with --import. Pin no platform.
Compare docker images sizes before and after, and test stack:backend + test:e2e on this Mac.
```

#### R9: split the frontend component (optional)

```text
<common header>
Refactoring R9, branch refactor/r9-frontend-hooks. R7 must be merged.
Smell: a large component. services/frontend/src/App.tsx is about 290 lines with 12 useState calls.
Techniques:
- Extract Function as custom hooks: useJobHistory (polling and refresh), useLoadTest, useCopyTraceId.
- Extract Component: JobForm, LastResult, HistoryTable.
Add @testing-library/react and jsdom as dev dependencies, used only for the frontend Vitest project. Test the hooks and one rendering test per component. Then run npm run stack and check in the browser that submitting a job, the load test and copying a trace ID still work, and that the frontend's spans still reach Tempo.
```

### P6 · Item 6: evidence that the pipeline ran on every PR

```text
Read docs/trabalho-pratico/PLANO.md section 1. Item 6 of the assignment asks for the pipeline to run on every PR. That happens automatically (pull_request trigger), and main is protected by required checks. Collect the evidence:
1. Fetch:
   - every PR: gh pr list --state all --limit 100 --json number,title,headRefName,author,state,mergedAt,url;
   - for each PR, gh pr checks and gh run list --branch <head> --event pull_request --json databaseId,status,conclusion,createdAt,updatedAt,url,headSha;
   - the protection rule: gh api repos/IsilmeL/observabilidade/branches/main/protection.
   Save the raw JSON under docs/trabalho-pratico/evidencias/06-pipeline-nos-prs/raw/.
2. Write evidencias/06-pipeline-nos-prs/execucoes.md (pt-BR):
   - one row per PR: PR, técnica, autor, number of runs, whether a run failed and was then fixed, the result of each job (quality, test, sonar, e2e x64, e2e arm64), duration, link;
   - totals: runs, success rate, mean duration, and the failures the pipeline caught (what each one was and how it was fixed);
   - flag any PR that has no pull_request run;
   - Mermaid charts of pipeline duration per PR and, if the Sonar comments on the PRs give it, coverage per PR.
3. Replace the placeholder in RELATORIO.md section "6. Execução da pipeline em cada PR".
Open this as a PR on the branch docs/evidencias-pipeline. Do not merge.
```

### P7 · Item 7: final static analysis and comparison

```text
Read docs/trabalho-pratico/PLANO.md sections 1 and 1.6. Do item 7 of the assignment: analyze the final state with the same tool and scope as P3, then compare.
1. List the refactoring PRs and confirm they are all merged and that the last pipeline run on main passed. Compare sonar-project.properties with section 1.6 and with the baseline command saved in evidencias/03-analise-estatica-inicial/. List every difference in scope; the only expected ones are tests and coverage. Explain each difference.
2. The analysis of main after the last merge is the final one (version 2.0.0, from the properties file). If it is older than main's HEAD, rerun it with gh workflow run ci.yml --ref main and wait for it to finish and for Sonar to process it.
3. Export the same endpoints as P3 into evidencias/07-analise-estatica-final/raw/. Also export api/measures/search_history for the comparison metrics across every analysis.
4. Write evidencias/07-analise-estatica-final/comparacao.md (pt-BR) with:
   - a table of v1.0.0 against v2.0.0: absolute values, the difference and the % change for every metric;
   - a per-file table for the files the refactorings touched: cognitive complexity, ncloc, debt and smells, plus the size of the largest function before and after (measure it yourself from git show v1.0.0:<file> against main);
   - issues resolved against new issues, grouped by rule;
   - Mermaid charts: code smells, debt in minutes, coverage, duplication, and the cognitive complexity of the job handler;
   - the final state of the TD register (resolvida, parcial or aceita, with the PR that addressed each item). Update divida-tecnica.md to match;
   - an honest reading: which metrics got worse and why (for example, ncloc grows with tests and new modules; new issues may have been introduced), and what the code reading found that static analysis missed, and the other way round.
5. Replace the placeholder in RELATORIO.md section "7. Análise estática final e evolução". Open this as a PR on the branch docs/analise-estatica-final. Do not merge.
```

### P8 · Item 8: release v2.0.0 and deploy it

```text
Read docs/trabalho-pratico/PLANO.md section 1. Do item 8 of the assignment: release 2.0.0.
1. Check that every planned PR is merged, that P7's PR is merged, and that main is green. Show me the PRs merged since v1.0.0, then wait for my go-ahead.
2. Explain in two sentences why this is a major release by SemVer: the deployment interface changed (images are published and deployed by version with npm run deploy); the build depends on new workspace packages; a span was renamed in R2. If you find nothing breaking, say so, and let me choose between 2.0.0 (the assignment's example) and 1.1.0.
3. Create the annotated tag v2.0.0 on main's HEAD with the message "Versão 2.0.0 — após refatorações e pipeline de CI/CD" and push it. The pipeline publishes the 2.0.0 images and creates the GitHub Release: watch the run until it finishes. Then edit the release notes in pt-BR: a summary, the refactoring PRs with their techniques, the metric changes from P7, and how to deploy.
4. Deploy on this MacBook, the production target, from the published images: npm run deploy 2.0.0. If the GHCR packages are private, tell me to make them public or to log in. Verify with npm run test:e2e against that deployment, and record docker stats to show memory stays within the limits.
5. Save evidence to evidencias/08-versao-2.0.0/: the tag, release JSON, the publish run's URL, docker buildx imagetools inspect for each image (showing linux/amd64 and linux/arm64), the deploy log, the e2e output and docker stats. Replace the placeholder in RELATORIO.md section "8. Versão 2.0.0". Open this as a PR on the branch docs/versao-2.0.0. Do not merge.
```

### P9 · The deliverable: assemble the report

```text
Read docs/trabalho-pratico/PLANO.md and every file under docs/trabalho-pratico/. Finish docs/trabalho-pratico/RELATORIO.md in pt-BR, in an academic register, for Prof. Sofia Costa Paiva:
- Capa: university, institute, course, discipline, semester, the group members (ask me for their names), the repository URL, and the tags v1.0.0 and v2.0.0.
- Sumário das entregas: a table mapping each assignment item to what we delivered and where its evidence is.
- Sections 1 to 8, one per assignment item. Each covers what was done, how and why, the evidence (tables inline; screenshots embedded from evidencias/screenshots/; links to PRs, pipeline runs and SonarQube Cloud), and the result.
- 9. Conclusão: what improved, the debt that remains (the TD items we accepted), and lessons learned.
Then check:
- every link and image path resolves;
- every screenshot listed in PLANO.md section 4 exists (list the missing ones for me);
- every number in the text matches the raw JSON.
Export a PDF: use pandoc if it is installed; if not, ask me. Open this as a PR on the branch docs/relatorio-final. Do not merge.
```

---

## 4. Screenshot checklist

Save the screenshots to `docs/trabalho-pratico/evidencias/screenshots/` with the prefixes below. Take each one **before** merging the PR it belongs to.

| Prefix | What to capture |
|---|---|
| `01-` | Repository home page with the tag; Releases page showing v1.0.0; Settings → Collaborators with the professor |
| `03-` | Sonar Overview (Overall code) for v1.0.0; Issues filtered to code smells; Measures → Maintainability; Measures → Complexity by file |
| `04-` | Actions: the graph of PR #1's run with every job; the e2e job log with the telemetry test passing on both architectures; Packages after the first run on `main` |
| `05-R<n>-` | For each refactoring PR: the PR header (title, label); the Checks section, all green; Sonar's comment; the Files changed summary |
| `06-` | Actions filtered by event `pull_request`; Settings → Branches (the protection rule); a PR blocked by a failing check, if that ever happened (good evidence that the pipeline caught something) |
| `07-` | Sonar Overview for v2.0.0, both Overall code and *New code since 1.0.0*; the Activity graph (code smells, debt, coverage over time) |
| `08-` | Releases page showing v2.0.0; a package page showing the `2.0.0` tag with both architectures; the terminal running `npm run deploy 2.0.0` + e2e; a job's trace in Grafana on the 2.0.0 deployment |

---

## 5. If time is short

The smallest set that still covers all eight items: P1 → P2 and P3 in parallel → P4 → R1 → R2 and R4 in parallel → P6 → P7 → P8 → P9. Add R3 next, then R5–R7. Skip R8 and R9.
