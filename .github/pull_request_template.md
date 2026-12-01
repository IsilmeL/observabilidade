<!--
Título de refatorações: refactor(<escopo>): <Técnica do catálogo> — <o quê> [TD-xx]
Em PRs que não são refatorações, escreva "Não se aplica" nas seções 1 e 2.
-->

## 1. Técnica de refatoração aplicada

<!-- Nome da técnica no catálogo de Fowler (Refactoring, 2ª ed.) e link, por exemplo:
[Extract Function](https://refactoring.com/catalog/extractFunction.html) -->

## 2. Code smell e dívida técnica tratada

<!-- O smell removido e os itens do registro (docs/trabalho-pratico/evidencias/02-leitura-de-codigo/divida-tecnica.md): TD-xx -->

## 3. O que mudou (antes → depois)

<!-- Trechos curtos ou descrição da estrutura antes e depois. -->

## 4. Como o comportamento preservado foi verificado

<!-- Testes de caracterização e e2e que continuam passando sem alteração. Nomes de spans, atributos, métricas e logs mantidos. -->

## 5. Testes adicionados e cobertura

<!-- Testes unitários novos (pela seam criada) e a cobertura antes → depois. -->

## 6. Checklist do CLAUDE.md

- [ ] `npm run typecheck` (`tsc --noEmit`) sem erros
- [ ] `npm run lint` sem erros
- [ ] `npm run test:coverage` passando
- [ ] `npm run stack:backend` + `npm run test:e2e` passando, incluindo o teste de telemetria (traces atravessam os serviços; logs com `trace_id` e `span_id`)
- [ ] Versão de cada serviço alterado incrementada (PLANO.md, seção 1.8)
- [ ] Testado no MacBook Neo (obrigatório quando há mudança de Docker, dependências ou memória). Onde foi testado:

## 7. Evidências

- Execução do CI:
- SonarQube Cloud no PR (issues novas, cobertura e duplicação no código novo, quality gate):
