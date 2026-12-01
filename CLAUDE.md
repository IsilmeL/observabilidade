# CLAUDE.md

Regras obrigatórias para todo o desenvolvimento neste projeto.

## Arquitetura & Ambiente

- **Alvo obrigatório:** o projeto DEVE rodar no MacBook Neo (arm64, 8GB RAM). Todas as decisões de memória e dependências partem desse limite.
- **Compatibilidade secundária:** o projeto também deve rodar em Linux x86_64 (WSL2 no Windows). Funcionar apenas no WSL2 não basta para considerar que roda no MacBook.
- Monorepo **Node.js 24** com TypeScript estrito usando npm workspaces (`packages/*` e `services/*`). A versão é a mesma no host e nos containers: mantenha o `.nvmrc`, o `engines.node` do `package.json` e as imagens base dos Dockerfiles na versão 24.
- Todos os pacotes e serviços usam **ESM**: `"type": "module"` no `package.json`, `module` e `moduleResolution` como `NodeNext` no `tsconfig`, e imports relativos com extensão `.js`. Não use `require`.
- Limites rígidos de RAM no `docker-compose.yml`: máximo `256M` por container Node.js (`NODE_OPTIONS="--max-old-space-size=192"`), `384M` para o `otel-collector` (com `memory_limiter` em 300 MiB) e `1536M` para o container `grafana/otel-lgtm`. A soma (~2,9 GiB) exige uma VM do Docker com 4 GiB no macOS.
- O `frontend` (Vite + React) NÃO roda dentro do Docker para economizar memória; ele roda localmente no host (`npm run dev --workspace=services/frontend`).
- Framework HTTP padrão para todos os serviços backend: Fastify.

## Portabilidade (arm64 e x86_64)

- NÃO defina `platform` no Docker Compose, nem `--platform` fixo nos Dockerfiles. Cada máquina deve usar sua arquitetura nativa.
- Use apenas imagens Docker multi-arch, com suporte a `linux/arm64` e `linux/amd64`.
- NÃO copie `node_modules` entre máquinas ou do host para o container. Inclua-o no `.dockerignore` e instale as dependências em cada ambiente com `npm ci`.
- Mantenha no `package-lock.json` as dependências nativas opcionais das duas plataformas; não o edite para atender a apenas uma.
- Scripts devem funcionar no macOS e no Linux: não dependa de opções exclusivas das ferramentas GNU ou BSD.
- O nome dos arquivos nos imports deve respeitar exatamente maiúsculas e minúsculas (o sistema de arquivos do macOS normalmente não diferencia; o do Linux diferencia).

## Regras Críticas de OpenTelemetry

- Cada serviço backend tem um `src/instrumentation.ts`, que registra o hook de ESM e executa `initTelemetry(serviceName)`:

  ```ts
  import { register } from 'node:module';
  import { initTelemetry } from '<pacote-de-telemetria>';

  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
  initTelemetry('<nome-do-servico>');
  ```

- Esse arquivo DEVE ser carregado com `--import`, antes do ponto de entrada da aplicação: `node --import ./dist/instrumentation.js ./dist/index.js`. Vale para os scripts de desenvolvimento, os de produção e os containers.
- NÃO inicialize a telemetria com um import na primeira linha de `index.ts`: em ESM, os imports estáticos são carregados antes de o código do módulo executar.
- `instrumentation.ts` e o pacote de telemetria NÃO podem importar `fastify` ou `pino`, direta ou indiretamente.
- Cada serviço deve declarar `@opentelemetry/instrumentation` em suas dependências.
- **Transporte OTLP:** os serviços backend exportam traces, métricas e logs via **gRPC** para o collector (`OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4317`, sem caminho; `http://` indica conexão sem TLS), usando os exporters `@opentelemetry/exporter-*-otlp-grpc`. O frontend roda no navegador, que não suporta gRPC: ele exporta via **HTTP** para `http://localhost:4318/v1/traces`, com CORS liberado no receiver HTTP do collector. Não troque o transporte do backend para HTTP.
- Use o `fetch` nativo do Node.js (powered by Undici) para chamadas HTTP entre serviços. A propagação do header W3C `traceparent` depende do `@opentelemetry/instrumentation-undici` estar ativo em `initTelemetry`; o `instrumentation-http` não intercepta o `fetch`.
- Todos os logs devem usar `pino` integrado ao `@opentelemetry/instrumentation-pino` para injetar `trace_id` e `span_id` automaticamente (em logs emitidos dentro de um span) e exportá-los via OTLP. `initTelemetry` deve configurar o processador e o exportador OTLP de logs.

## Verificação

- Sempre compile/verifique tipos (`tsc --noEmit`) após criar ou editar cada pacote/serviço.
- Ao criar ou alterar a telemetria, confirme em execução que os traces atravessam os serviços e que os logs chegam com `trace_id` e `span_id`. A verificação de tipos não detecta falhas de instrumentação.
- Uma mudança em Docker, dependências ou consumo de memória só está validada para o alvo depois de testada no MacBook Neo. Se o teste foi feito apenas no WSL2, informe isso.
