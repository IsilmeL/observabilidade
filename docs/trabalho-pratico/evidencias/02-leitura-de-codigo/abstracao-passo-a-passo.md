# Leitura de código por Abstração Passo a Passo (Stepwise Abstraction)

- **Item 2 do enunciado:** aplicar uma técnica de leitura de código em um ponto crucial do projeto e identificar dívida técnica.
- **Versão lida:** tag `v1.0.0` (commit `41903e5`). Todas as referências de linha são de `git show v1.0.0:<arquivo>`.
- **Resultado:** o registro de dívida técnica está em [divida-tecnica.md](divida-tecnica.md) (itens TD-01 a TD-27).

## 1. A técnica e por que a escolhemos

A **Abstração Passo a Passo** (Linger, Mills & Witt, *Structured Programming: Theory and Practice*, 1979) é uma técnica de leitura de baixo para cima:

1. o leitor divide o código em **blocos primos**: sequências, `if/else`, laços e `try/catch/finally`. Neste código, os *callbacks* de span também contam como blocos, pois delimitam uma etapa de negócio;
2. escreve a **abstração funcional** de cada bloco (o que ele calcula, a partir de quais entradas e estado, com quais efeitos colaterais), começando pelos blocos mais internos;
3. compõe as abstrações para cima até obter **uma única especificação derivada** para a função inteira;
4. compara a especificação derivada com a **especificação pretendida**. Cada divergência, suposição oculta ou bloco difícil de abstrair é um defeito ou uma dívida.

É a técnica de leitura do experimento de Basili & Selby (1987, *IEEE TSE* 13(12)). Nele, a leitura por abstração passo a passo encontrou mais defeitos de interface e de lógica do que o teste funcional e o estrutural, a um custo menor por defeito. Ela foi escolhida por três motivos:

- **O projeto não tem testes** (cobertura 0%). Uma técnica de leitura que não depende de executar o código é a única forma sistemática de verificar a lógica.
- **A especificação pretendida existe por escrito**: a tabela de serviços e a de cenários do README, e as descrições dos cenários no RUNBOOK. A comparação do passo 4 tem, portanto, uma referência concreta.
- **O alvo é pequeno e denso**: dois handlers, com 98 e 76 linhas. Cabe ler cada linha, e o efeito colateral de cada bloco importa (créditos, chamadas HTTP, telemetria).

## 2. Por que este é o ponto crucial

Os dois handlers lidos concentram **toda a lógica de negócio** do sistema. Os outros dois serviços são infraestrutura: o `api-gateway` autentica, limita a taxa e repassa; o `external-provider` é um simulador.

| Critério | Onde aparece |
|---|---|
| **Regras de negócio** | `core-business` `POST /jobs` decide se um job é aceito (tipo de agente, saldo mínimo) e qual é o seu resultado |
| **Créditos (cobrança)** | O mesmo handler calcula o custo de cada job (`ceil(tokens/10)`) e é o único código que altera o saldo. Um erro aqui é um erro de cobrança |
| **Cadeia distribuída** | O handler chama o `agent-adapter`, que chama o `external-provider` com até duas tentativas. O resultado do job depende do `POST /execute` do adapter, por isso ele também foi lido |
| **Fonte da telemetria de negócio** | Os spans `validate-job-and-credits`, `prepare-agent-context`, `settle-credits`, `translate-agent-payload` e `call-external-agent`, o evento `retrying_external_agent` e as métricas `agent_jobs`, `agent_tokens_consumed`, `agent_job_duration` e `agent_provider_retries` nascem aqui. Os dashboards Job Inspector e SRE Overview consultam esses nomes |

## 3. Passo 1: listagens numeradas

Os números são as linhas reais dos arquivos na `v1.0.0`. O contexto de módulo usado pelos handlers (constantes e estado) vem antes de cada handler.

### 3.1 `services/core-business/src/index.ts`

Contexto de módulo (linhas 6–14, 57–65):

```ts
  6  const SERVICE_NAME = 'core-business';
  7  const PORT = 3002;
  8  const AGENT_ADAPTER_URL = process.env['AGENT_ADAPTER_URL'] || 'http://agent-adapter:3003';
  9  // The adapter can take ~6 s in the timeout scenario (two provider attempts plus the retry delay).
 10  const ADAPTER_TIMEOUT_MS = 10_000;
 11  const INITIAL_BALANCE = 1000;
 12  const MIN_BALANCE = 50;
 13  const HISTORY_SIZE = 50;
 14  const AGENT_TYPES = ['summarizer', 'code-reviewer', 'extractor'] as const;
...
 57  let balance = INITIAL_BALANCE;
 58  const history: JobRecord[] = [];
 59
 60  const isAgentType = (value: string): value is AgentType => (AGENT_TYPES as readonly string[]).includes(value);
 61
 62  function recordJob(job: JobRecord): void {
 63    history.unshift(job);
 64    if (history.length > HISTORY_SIZE) history.length = HISTORY_SIZE;
 65  }
```

Handler `POST /jobs` (linhas 84–197):

```ts
 84  app.post<{ Body: JobBody }>(
 85    '/jobs',
 86    {
 87      schema: {
 88        body: {
 89          type: 'object',
 90          required: ['jobName', 'agentType', 'inputData'],
 91          properties: {
 92            jobName: { type: 'string', minLength: 1 },
 93            agentType: { type: 'string' },
 94            inputData: { type: 'string' },
 95          },
 96        },
 97      },
 98    },
 99    async (request, reply) => {
100      const startedAt = performance.now();
101      const jobId = randomUUID();
102      const { jobName, inputData } = request.body;
103      const traceId = trace.getActiveSpan()?.spanContext().traceId ?? '';
104      const scenarioHeader = request.headers['x-simulate-scenario'];
105      const scenario = Array.isArray(scenarioHeader) ? scenarioHeader[0] : scenarioHeader;
106
107      // 1. validate-job-and-credits
108      const rejection = tracer.startActiveSpan('validate-job-and-credits', (span) => {
109        try {
110          span.setAttributes({ 'job.id': jobId, 'credits.balance': balance });
111          if (!isAgentType(request.body.agentType)) {
112            span.setStatus({ code: SpanStatusCode.ERROR, message: 'unknown agentType' });
113            return { code: 400, error: `Unknown agentType '${request.body.agentType}'` };
114          }
115          if (balance < MIN_BALANCE) {
116            span.setStatus({ code: SpanStatusCode.ERROR, message: 'insufficient credits' });
117            return { code: 422, error: `Insufficient credits: ${balance} available, ${MIN_BALANCE} required` };
118          }
119          return null;
120        } finally {
121          span.end();
122        }
123      });
124      if (rejection) {
125        request.log.warn({ jobId, jobName, reason: rejection.error }, 'job rejected');
126        return reply.code(rejection.code).send({ error: rejection.error, traceId });
127      }
128      const agentType = request.body.agentType as AgentType;
129
130      // 2. prepare-agent-context
131      const outcome = await tracer.startActiveSpan('prepare-agent-context', async (span) => {
132        span.setAttributes({ 'job.id': jobId, 'job.name': jobName, 'job.agent_type': agentType });
133        try {
134          const headers: Record<string, string> = { 'content-type': 'application/json' };
135          if (scenario) headers['x-simulate-scenario'] = scenario;
136          const res = await fetch(`${AGENT_ADAPTER_URL}/execute`, {
137            method: 'POST',
138            headers,
139            body: JSON.stringify({ jobId, jobName, agentType, inputData }),
140            signal: AbortSignal.timeout(ADAPTER_TIMEOUT_MS),
141          });
142          const body = (await res.json()) as AdapterSuccess | { error?: string };
143          if (!res.ok) {
144            const message = 'error' in body && body.error ? body.error : `Agent adapter returned ${res.status}`;
145            return { ok: false as const, error: new JobFailedError(message) };
146          }
147          return { ok: true as const, result: body as AdapterSuccess };
148        } catch (err) {
149          return { ok: false as const, error: err instanceof Error ? err : new Error(String(err)) };
150        } finally {
151          span.end();
152        }
153      });
154
155      // 3. settle-credits
156      const job = tracer.startActiveSpan('settle-credits', (span) => {
157        try {
158          const base = { jobId, jobName, agentType, traceId, createdAt: new Date().toISOString() };
159          // Job identity lives on spans only (traces), never on metric labels.
160          span.setAttributes({ 'job.id': jobId, 'job.name': jobName, 'job.agent_type': agentType });
161          if (outcome.ok) {
162            // Concurrent jobs can pass validation together, so never take more than is left.
163            const cost = Math.ceil(outcome.result.tokensUsed / 10);
164            const creditsConsumed = Math.min(cost, balance);
165            balance -= creditsConsumed;
166            tokensCounter.add(outcome.result.tokensUsed, { agent_type: agentType });
167            span.setAttributes({
168              'job.status': 'COMPLETED',
169              'job.tokens_used': outcome.result.tokensUsed,
170              'credits.consumed': creditsConsumed,
171              'credits.balance': balance,
172            });
173            return { ...base, status: 'COMPLETED' as const, creditsConsumed };
174          }
175          span.setAttributes({ 'job.status': 'FAILED', 'credits.consumed': 0, 'credits.balance': balance });
176          span.recordException(outcome.error);
177          span.setStatus({ code: SpanStatusCode.ERROR, message: outcome.error.message });
178          return { ...base, status: 'FAILED' as const, creditsConsumed: 0, error: outcome.error.message };
179        } finally {
180          span.end();
181        }
182      });
183
184      const durationMs = Math.round(performance.now() - startedAt);
185      const record: JobRecord = { ...job, durationMs };
186      recordJob(record);
187      jobsCounter.add(1, { agent_type: agentType, status: record.status });
188      durationHistogram.record(durationMs, { agent_type: agentType });
189
190      if (record.status === 'COMPLETED') {
191        request.log.info({ jobId, agentType, creditsConsumed: record.creditsConsumed, balance }, 'job completed');
192        return reply.code(201).send(record);
193      }
194      request.log.error({ jobId, agentType, error: record.error }, 'job failed');
195      return reply.code(502).send(record);
196    },
197  );
```

### 3.2 `services/agent-adapter/src/index.ts`

Contexto de módulo (linhas 5–19, 47):

```ts
  5  const SERVICE_NAME = 'agent-adapter';
  6  const PORT = 3003;
  7  const EXTERNAL_PROVIDER_URL = process.env['EXTERNAL_PROVIDER_URL'] || 'http://external-provider:3004';
  8  // Each provider attempt takes at most 1100 + 1800 ms (timeout scenario).
  9  const PROVIDER_TIMEOUT_MS = 5000;
 10  const RETRY_DELAY_MS = 200;
 11  const MAX_ATTEMPTS = 2;
 12  const RETRYABLE_STATUSES = new Set([429, 504]);
 13
 14  const SYSTEM_INSTRUCTIONS = {
 15    summarizer: 'You are a summarization agent. Produce a concise, faithful summary of the input.',
 16    'code-reviewer': 'You are a code review agent. Point out bugs, risks and concrete improvements.',
 17    extractor: 'You are an extraction agent. Return the key entities and facts as structured data.',
 18  } as const;
 19  type AgentType = keyof typeof SYSTEM_INSTRUCTIONS;
...
 47  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
```

Handler `POST /execute` (linhas 58–150):

```ts
 58  app.post<{ Body: ExecuteBody }>(
 59    '/execute',
 60    {
 61      schema: {
 62        body: {
 63          type: 'object',
 64          required: ['jobId', 'jobName', 'agentType', 'inputData'],
 65          properties: {
 66            jobId: { type: 'string', minLength: 1 },
 67            jobName: { type: 'string', minLength: 1 },
 68            agentType: { type: 'string', enum: Object.keys(SYSTEM_INSTRUCTIONS) },
 69            inputData: { type: 'string' },
 70          },
 71        },
 72      },
 73    },
 74    async (request, reply) => {
 75      const { jobId, agentType } = request.body;
 76      const scenarioHeader = request.headers['x-simulate-scenario'];
 77      const scenario = Array.isArray(scenarioHeader) ? scenarioHeader[0] : scenarioHeader;
 78
 79      const providerRequest = tracer.startActiveSpan('translate-agent-payload', (span) => {
 80        const payload: ProviderRequest = {
 81          task_id: jobId,
 82          system_instruction: SYSTEM_INSTRUCTIONS[agentType],
 83          user_payload: request.body.inputData,
 84          max_tokens: 1000,
 85        };
 86        span.setAttributes({ 'job.id': jobId, 'job.agent_type': agentType });
 87        span.end();
 88        return payload;
 89      });
 90
 91      return tracer.startActiveSpan('call-external-agent', async (span) => {
 92        try {
 93          let lastStatus: number | null = null;
 94          for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
 95            span.setAttribute('agent.attempts', attempt);
 96            const headers: Record<string, string> = {
 97              'content-type': 'application/json',
 98              'x-attempt': String(attempt),
 99            };
100            if (scenario) headers['x-simulate-scenario'] = scenario;
101
102            let res: Response;
103            try {
104              res = await fetch(`${EXTERNAL_PROVIDER_URL}/v1/agent/run`, {
105                method: 'POST',
106                headers,
107                body: JSON.stringify(providerRequest),
108                signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
109              });
110            } catch (err) {
111              span.recordException(err as Error);
112              span.setStatus({ code: SpanStatusCode.ERROR, message: 'provider unreachable' });
113              request.log.error({ err, jobId, attempt }, 'external provider unreachable');
114              return reply.code(502).send({ error: 'External provider unreachable', providerStatus: null });
115            }
116
117            lastStatus = res.status;
118            span.setAttribute('agent.provider.status_code', res.status);
119
120            if (res.ok) {
121              const body = (await res.json()) as ProviderSuccess;
122              request.log.info({ jobId, attempt, tokensUsed: body.usage.tokens_used }, 'agent executed');
123              return reply.code(200).send({
124                output: body.output,
125                tokensUsed: body.usage.tokens_used,
126                steps: body.usage.steps,
127              });
128            }
129
130            await res.body?.cancel();
131            if (!RETRYABLE_STATUSES.has(res.status) || attempt === MAX_ATTEMPTS) break;
132
133            span.addEvent('retrying_external_agent', { attempt, status: res.status });
134            retriesCounter.add(1, { status_code: String(res.status) });
135            request.log.warn({ jobId, attempt, status: res.status }, 'retrying external agent');
136            await sleep(RETRY_DELAY_MS);
137          }
138
139          span.setStatus({ code: SpanStatusCode.ERROR, message: `provider returned ${lastStatus}` });
140          request.log.error({ jobId, providerStatus: lastStatus }, 'external agent failed');
141          return reply.code(502).send({
142            error: `External provider failed with status ${lastStatus}`,
143            providerStatus: lastStatus,
144          });
145        } finally {
146          span.end();
147        }
148      });
149    },
150  );
```

## 4. Passo 2: blocos primos e abstrações funcionais

Notação: `balance` e `history` são o estado global do módulo; `R` é a resposta HTTP; "⇒" separa a condição do resultado. Os blocos estão listados do mais interno para o mais externo em cada nível.

### 4.1 `core-business` `POST /jobs`

| Id | Linhas | Tipo | Abstração funcional derivada |
|---|---|---|---|
| C1 | 100–105 | sequência | `t0 := agora`; `jobId := UUID novo`; `jobName, inputData := corpo`; `traceId := traceId do span ativo ou ''`; `scenario := 1º valor do header x-simulate-scenario, se for array, ou o próprio valor`. Sem efeitos colaterais |
| C2.1 | 110 | sequência | Grava no span `job.id` e `credits.balance` = saldo **lido neste instante** (t1) |
| C2.2 | 111–114 | if | `agentType ∉ AGENT_TYPES` ⇒ span ERROR; devolve `{400, "Unknown agentType '<x>'"}` |
| C2.3 | 115–118 | if | `balance(t1) < 50` ⇒ span ERROR; devolve `{422, "Insufficient credits: <b> available, 50 required"}` |
| C2.4 | 119 | sequência | Caso contrário, devolve `null` (aceito) |
| C2.5 | 120–122 | finally | Encerra o span em qualquer caminho |
| **C2** | 108–123 | callback de span `validate-job-and-credits` (try/finally) | `rejection := validar(agentType, balance(t1)) ∈ {(400,msg), (422,msg), null}`. Lê o estado global; não o altera |
| C3 | 124–127 | if | `rejection ≠ null` ⇒ log `warn 'job rejected'`; `R := rejection.code {error, traceId}`; **fim**. Nada é gravado em `history` nem nas métricas |
| C4 | 128 | sequência | `agentType := corpo.agentType as AgentType`. Cast: o estreitamento de tipo feito em C2.2 fica dentro do callback e não chega aqui |
| C5.1 | 132 | sequência | Grava no span `job.id`, `job.name`, `job.agent_type` |
| C5.2 | 134–135 | sequência + if | Monta os headers; repassa `x-simulate-scenario` se `scenario` for *truthy* |
| C5.3 | 136–141 | sequência | `POST {AGENT_ADAPTER_URL}/execute` com `{jobId, jobName, agentType, inputData}` e timeout de 10 s (efeito: chamada HTTP, com `traceparent` propagado pelo undici) |
| C5.4 | 142 | sequência | `body := res.json()`, **antes** de olhar o status. Lança exceção se o corpo não for JSON |
| C5.5 | 143–146 | if | `!res.ok` ⇒ `{ok:false, JobFailedError(body.error ou "Agent adapter returned <s>")}` |
| C5.6 | 147 | sequência | Caso contrário, `{ok:true, result: body as AdapterSuccess}`. Cast sem validação do formato |
| C5.7 | 148–149 | catch | Qualquer exceção (rede, `TimeoutError` aos 10 s, JSON inválido em C5.4) ⇒ `{ok:false, Error(e)}` |
| C5.8 | 150–152 | finally | Encerra o span. **Em nenhum caminho o span recebe status ERROR ou registra a exceção** |
| **C5** | 131–153 | callback de span assíncrono `prepare-agent-context` (try/catch/finally) | `outcome := chamarAdapter(job, scenario) ∈ {ok(result não validado), falha(erro)}` em ≤ 10 s. Não toca no estado global. É neste bloco que o `await` acontece: entre t1 (C2) e t2 (C6), outros jobs podem rodar |
| C6.1 | 158–160 | sequência | `base := {jobId, jobName, agentType, traceId, createdAt := agora (t2)}`; atributos de identidade no span |
| C6.2 | 161–174 | if (sucesso) | `cost := ceil(tokensUsed/10)`; `consumed := min(cost, balance(t2))`; `balance := balance(t2) − consumed`; `agent_tokens_consumed += tokensUsed {agent_type}`; atributos; devolve registro COMPLETED com `consumed` |
| C6.3 | 175–178 | sequência (falha) | `consumed := 0`; registra a exceção e o status ERROR **neste** span; devolve registro FAILED com `error := mensagem` |
| C6.4 | 179–181 | finally | Encerra o span |
| **C6** | 156–182 | callback de span `settle-credits` (try/finally) | `job := liquidar(outcome, balance(t2))`. **Única escrita em `balance` no handler.** Cobra no máximo o saldo restante; falha custa 0 |
| C7 | 184–188 | sequência | `durationMs := round(agora − t0)`; `history := [record] ++ history`, truncado em 50; `agent_jobs {agent_type, status} += 1`; `agent_job_duration.record(durationMs)` |
| C8 | 190–195 | if/else | `status = COMPLETED` ⇒ log `info` (com o saldo) e `R := 201 record`; senão log `error` e `R := 502 record` |

**Abstração do handler (composição de C1…C8):**

```
POST /jobs(corpo, scenario):
  corpo inválido pelo schema                ⇒ 400 no formato do Fastify (antes do handler)
  agentType desconhecido                    ⇒ 400 {error, traceId}; estado inalterado; sem histórico nem métrica
  balance(t1) < 50                          ⇒ 422 {error, traceId}; estado inalterado; sem histórico nem métrica
  senão chama o adapter (≤ 10 s) e, em t2 ≥ t1:
    sucesso (2xx com JSON)                  ⇒ balance −= min(ceil(tokensUsed/10), balance(t2));
                                               histórico += COMPLETED; métricas; 201 record
    qualquer falha (não 2xx, rede, timeout,
      corpo não JSON)                       ⇒ custo 0; histórico += FAILED; métricas; 502 record {error}
  em todos os casos aceitos: createdAt = instante da liquidação (t2), não o da chegada (t0)
```

### 4.2 `agent-adapter` `POST /execute`

| Id | Linhas | Tipo | Abstração funcional derivada |
|---|---|---|---|
| A1 | 75–77 | sequência | `jobId, agentType := corpo` (já validados pelo enum do schema, linha 68); `scenario` normalizado como em C1 |
| A2 | 79–89 | callback de span `translate-agent-payload` | `providerRequest := {task_id: jobId, system_instruction: SYSTEM_INSTRUCTIONS[agentType], user_payload: inputData, max_tokens: 1000}`; atributos; encerra o span. Função pura, exceto pelo span |
| A3.1 | 93 | sequência | `lastStatus := null` |
| A3.2.1 | 95–100 | sequência + if | Atributo `agent.attempts := attempt`; headers com `x-attempt` e, se houver, `x-simulate-scenario` |
| A3.2.2 | 102–115 | try/catch | `POST {EXTERNAL_PROVIDER_URL}/v1/agent/run` com timeout de 5 s. Exceção (rede ou `TimeoutError`) ⇒ span ERROR `'provider unreachable'`; log `error`; `R := 502 {error:'External provider unreachable', providerStatus:null}`; **sai do handler, sem nova tentativa** |
| A3.2.3 | 117–118 | sequência | `lastStatus := status`; atributo `agent.provider.status_code` |
| A3.2.4 | 120–128 | if | `2xx` ⇒ `body := res.json() as ProviderSuccess` (sem validação nem try); log `info`; `R := 200 {output, tokensUsed, steps}`; **sai** |
| A3.2.5 | 130–131 | sequência + if | Descarta o corpo; `status ∉ {429, 504}` ou última tentativa ⇒ `break` |
| A3.2.6 | 133–136 | sequência | Evento `retrying_external_agent {attempt, status}`; `agent_provider_retries {status_code} += 1`; log `warn`; espera 200 ms |
| **A3.2** | 94–137 | laço `for attempt = 1..2` | Dada a sequência de respostas do provedor r1, r2: r1 é exceção ⇒ 502 unreachable; r1 é 2xx ⇒ 200; r1 ∈ {429, 504} ⇒ espera 200 ms e aplica a mesma regra a r2 (exceção ⇒ 502 unreachable; 2xx ⇒ 200; outro status ⇒ sai do laço); r1 com outro status não-2xx ⇒ sai do laço. **Três saídas dentro do laço** (114, 123 e o `break` em 131) |
| A3.3 | 139–144 | sequência | Após o laço: span ERROR; log `error`; `R := 502 {error:'External provider failed with status <lastStatus>', providerStatus}` |
| A3.4 | 145–147 | finally | Encerra o span |
| **A3** | 91–148 | callback de span assíncrono `call-external-agent` (try/finally) | `R := chamarComRetry(providerRequest, scenario)`, conforme A3.2 e A3.3 |

**Abstração do handler:**

```
POST /execute(corpo, scenario):
  corpo inválido ou agentType fora do enum  ⇒ 400 no formato do Fastify
  senão traduz o contrato (max_tokens fixo em 1000) e chama o provedor:
    2xx na 1ª ou na 2ª tentativa            ⇒ 200 {output, tokensUsed, steps}
    429/504 na 1ª, então falha na 2ª        ⇒ 502 {error: "...status <s2>", providerStatus: s2}
    outro status não-2xx                    ⇒ 502 {error: "...status <s>",  providerStatus: s}, sem retry
    exceção de rede ou timeout (5 s)        ⇒ 502 {error: "External provider unreachable"}, sem retry
  duração máxima: < 5 s + 0,2 s + 5 s = 10,2 s
```

## 5. Passo 3: especificação derivada do fluxo e comparação com a pretendida

**Especificação derivada do fluxo** (`core-business` composto com o `agent-adapter`):

> Um job é aceito se o tipo de agente é um dos três conhecidos e o saldo **observado na chegada** é de pelo menos 50 créditos. O job aceito é executado pelo adapter, que faz até duas tentativas no provedor; a segunda só acontece se a primeira devolver 429 ou 504. Se o provedor responder com sucesso, o job é COMPLETED e custa `ceil(tokens/10)` créditos (12 a 85), **limitado ao saldo existente no momento da liquidação**. Qualquer outra situação deixa o job FAILED, sem custo. Jobs aceitos entram no histórico (últimos 50) e nas métricas; jobs rejeitados (400/422) não entram em nenhum dos dois. O `core-business` desiste do adapter após 10 s, embora o adapter possa trabalhar até 10,2 s.

**Especificação pretendida:** README (tabela de serviços e tabela de cenários) e RUNBOOK (seção 5, "What each scenario does" e "Generate traffic"; seção 6.1, árvore de spans).

| # | Regra pretendida (fonte) | O que o código faz (derivado) | Resultado | TD |
|---|---|---|---|---|
| 1 | core-business "validates the job" (README) | Valida o tipo de agente à mão (60, 111), fora do schema (93), com corpo de erro próprio (113, 126); os demais campos são validados pelo schema do Fastify, com outro formato de erro | Coerente, com dois formatos de erro 400 | TD-09, TD-10 |
| 2 | "checks credits": "jobs need at least 50" (RUNBOOK §5) | Verifica `balance ≥ 50` em t1 (115) e cobra em t2 (164), após um `await` (131) | **Divergente.** Os 50 créditos não garantem o pagamento: o custo vai até 85, e o `min` (164) cobra menos, em silêncio, sempre que o saldo em t2 fica abaixo do custo, mesmo sem concorrência | TD-02, TD-03 |
| 3 | "each job costs 12–85 credits" (RUNBOOK §5) | `ceil(tokens/10)` (163) com tokens de 120 a 850 (provider 68) ⇒ 12 a 85 | Coerente; o divisor 10 é um número mágico e a faixa só é documentada no RUNBOOK | TD-16 |
| 4 | "calls the adapter" (README); árvore com `prepare-agent-context` → `POST` (RUNBOOK §6.1) | O span `prepare-agent-context` (131) faz a chamada HTTP (136) | Coerente com o RUNBOOK, mas o nome do span não descreve o que ele faz | TD-04 |
| 5 | "settles credits" (README) | Sucesso cobra; falha custa 0 (175) | Coerente; a regra "job que falha não é cobrado" não está escrita no README nem no RUNBOOK | TD-03 |
| 6 | "keeps the last 50 jobs" (README) | `HISTORY_SIZE = 50` (13, 64), apenas para jobs aceitos | Coerente; rejeições não entram no histórico (não documentado) | TD-12 |
| 7 | adapter "retries once on 429 or 504" (README) | `RETRYABLE_STATUSES = {429, 504}`, `MAX_ATTEMPTS = 2` (11–12, 131) | Coerente. Não documentado: timeout ou erro de rede **não** tem nova tentativa e é relatado como "unreachable" (110–114) | TD-14 |
| 8 | `normal` ⇒ 201 COMPLETED, 0,25–1,1 s (README, RUNBOOK) | Provedor dorme 250–1100 ms (provider 52) e devolve 200 | Coerente | — |
| 9 | `rate_limit` ⇒ 429 na 1ª tentativa, evento `retrying_external_agent`, espera de 200 ms, retry com sucesso (RUNBOOK) | A3.2.5 e A3.2.6 (130–136); provedor devolve 429 só com `x-attempt = 1` (provider 54) | Coerente | — |
| 10 | `timeout` ⇒ 504 nas duas tentativas, cerca de 4–6 s (RUNBOOK) | Cada tentativa leva 0,25–1,1 s + 1,8 s = 2,05–2,9 s; total de 4,3–6,0 s com a espera de 200 ms | Coerente (5,6 s medidos na verificação da v1.0.0) | — |
| 11 | `agent_error` ⇒ 500, sem retry, exceção registrada em `settle-credits` (RUNBOOK) | 500 ∉ retryable (131); exceção registrada em C6.3 (176) | Coerente com o texto, mas a exceção fica no span da liquidação, não no span que fez a chamada que falhou | TD-05 |
| 12 | "the error status runs up the whole chain" (RUNBOOK §6.1) | `prepare-agent-context` nunca recebe status ERROR (131–153 não chamam `setStatus` nem `recordException`) | **Parcialmente divergente.** Um span de negócio na cadeia do erro fica sem status de erro | TD-05 |
| 13 | Histograma de duração de 10 ms a 10 s, pois jobs levam até ~6 s (README; comentário na linha 49) | O pior caso do adapter é 10,2 s, e o `core-business` corta aos 10 s | **Risco latente.** O limite superior do histograma e os timeouts só se relacionam por comentários | TD-06, TD-27 |
| 14 | "jobs by status" (README, métricas de negócio) | `agent_jobs` só recebe COMPLETED ou FAILED (187); 400 e 422 nunca são contados | **Divergente por omissão.** Falta de crédito (422) não aparece nos dashboards de métricas | TD-12 |
| 15 | `createdAt` do registro do job (contrato com o frontend, `api.ts` 17) | Atribuído na liquidação (158), não na chegada (100) | **Divergente do nome.** Na verificação da v1.0.0, o job `timeout` chegou às 20:39:53,4 e tem `createdAt` 20:39:59,018 (`durationMs` 5585) | TD-13 |

## 6. Passo 4: hipóteses testadas

Cada hipótese foi confirmada ou refutada **apenas com o código**. Itens novos encontrados durante a leitura estão na seção 7.

| # | Hipótese | Veredito | Evidência |
|---|---|---|---|
| H1 | O handler `POST /jobs` é uma *Long Function* que mistura validação, integração HTTP, cobrança, persistência, métricas e logs | **Confirmada** | 98 linhas (99–196). Validação: 108–127. HTTP: 131–153. Cobrança: 161–174. Persistência: 186. Métricas: 166, 187–188. Logs: 125, 191, 194. Telemetria de spans em C2, C5 e C6. O handler do adapter tem o mesmo problema em menor escala: laço de 44 linhas (94–137) com HTTP, política de retry, telemetria e mapeamento da resposta (TD-15) |
| H2 | `balance` e `history` são estado mutável no nível do módulo; validação e liquidação são separadas por um `await`, então jobs concorrentes podem todos passar pela checagem de `MIN_BALANCE`, e o `Math.min` cobra menos em silêncio | **Confirmada, e o problema é maior que o previsto** | `let balance` (57) e `const history` mutado por `unshift`/`length` (58, 63–64), alterados por três rotas (76, 79, 165, 186). Leitura em 115 (t1), `await` em 131, escrita em 164–165 (t2). Exemplo concorrente: saldo 60 e dois jobs de 48 ⇒ o primeiro paga 48, o segundo paga `min(48, 12) = 12` e é COMPLETED. Nenhum log ou atributo indica o desconto; só o comentário da linha 162 o admite. **Sem concorrência** também acontece: com saldo entre 50 e 84 e custo de até 85, um único job pode pagar menos que o custo. O comentário da linha 162 atribui o `min` apenas à concorrência, o que está incompleto (TD-03) |
| H3 | O span `prepare-agent-context` na verdade faz a chamada HTTP ao adapter | **Confirmada** | O span (131) contém o `fetch` (136–141) e a leitura da resposta (142–147). A única "preparação" são os headers (134–135). Além disso, o span nunca é marcado com erro (TD-05) |
| H4 | O orçamento de timeout está acoplado entre serviços só por comentários (gateway 12 s, core-business 10 s, adapter 2 × 5 s + 200 ms). O pior caso do adapter pode passar do timeout do core-business? | **Confirmada: sim, pode** | Constantes literais independentes em três arquivos: gateway `UPSTREAM_TIMEOUT_MS = 12_000` (10, comentário 9), core `ADAPTER_TIMEOUT_MS = 10_000` (10, comentário 9), adapter `PROVIDER_TIMEOUT_MS = 5000`, `RETRY_DELAY_MS = 200`, `MAX_ATTEMPTS = 2` (9–11, comentário 8). Pior caso: a 1ª tentativa devolve 504 perto dos 5 s, há a espera de 200 ms e a 2ª tentativa vai até o timeout de 5 s ⇒ **≈ 10,2 s > 10 s**. O core aborta, o job vira FAILED com a mensagem genérica do `TimeoutError` (148–149) e a resposta do adapter se perde. O comentário do core ("~6 s") descreve o simulador, não o limite real do adapter. O simulador fica em ≤ 6,0 s, então a falha é latente. Core 10 s < gateway 12 s está correto |
| H5 | `res.json()` é chamado antes de `res.ok` ser verificado | **Confirmada** | core-business 142 (`json`) vem antes de 143 (`if (!res.ok)`). Uma resposta de erro sem corpo JSON (de um proxy, por exemplo) lança `SyntaxError`, cai no `catch` (148) e o job registra o erro de parse em vez de `Agent adapter returned <status>`: o status HTTP se perde. No adapter a ordem está certa (120 antes de 121), mas o `res.json()` da linha 121 não tem `try` nem validação (TD-07) |
| H6 | O core-business verifica `agentType` à mão enquanto o adapter usa um `enum` no JSON Schema; a lista de tipos existe em três lugares; um cast (`as AgentType`) substitui o tipo estreitado | **Confirmada** | Core: schema sem enum (93), checagem manual `isAgentType` (60, 111). Adapter: `enum: Object.keys(SYSTEM_INSTRUCTIONS)` (68). Três listas: core 14, chaves do adapter 14–18, frontend `api.ts` 4. Cast em 128: o estreitamento feito pelo *type guard* em 111 fica dentro do callback do span |
| H7 | Os quatro serviços leem o header `x-simulate-scenario` de quatro formas diferentes | **Parcialmente confirmada: três formas, duas semânticas** | Gateway 62–63: aceita só `string` não vazia; um array é descartado. Core 104–105 e adapter 76–77: código idêntico copiado (array ⇒ 1º elemento) e repasse se *truthy* (core 135, adapter 100). Provider 18–20 e 49: a mesma semântica do core, mas numa função `headerValue`. São três implementações para duas semânticas, e a lógica de repasse está duplicada (TD-11) |
| H8 | Todo serviço cria o app e chama `listen()` no topo do módulo, então nada pode ser testado em unidade, e não há nenhum teste | **Confirmada** | `listen` no topo do módulo: gateway 95–100, core 199–204, adapter 152–157, provider 78–83. O `app` é criado no módulo (34, 67, 49, 22) e não é exportado; as portas são constantes (gateway 7, core 7, adapter 6, provider 6). O gateway ainda inicia um `setInterval` ao ser importado (27–32). A árvore da `v1.0.0` não tem arquivos de teste, e nenhum `package.json` tem script `test` (TD-17, TD-24) |
| H9 | O código repetido de cada serviço (hook de nome de rota, `/health`, `listen` ou `exit`) está duplicado nos quatro serviços | **Confirmada** | Hook com o mesmo comentário: gateway 36–39, core 69–72, adapter 51–54, provider 24–27. `/health`: 89, 74, 56, 29. `listen` ou `exit` (6 linhas): ver H8. Criação do app com o logger: 34, 67, 49, 22. `sleep` duplicado: adapter 47, provider 15. Os quatro `instrumentation.ts` só diferem no nome do serviço (TD-18) |

## 7. Achados além das hipóteses

Itens que a leitura encontrou e que não estavam na lista inicial. Todos estão no registro de dívida técnica.

- **Resposta do adapter usada sem validação (TD-08).** `body as AdapterSuccess` (147) e `Math.ceil(outcome.result.tokensUsed / 10)` (163). Se `tokensUsed` faltar, `cost` vira `NaN`, `min(NaN, balance)` é `NaN` e `balance` passa a valer `NaN` (165). A partir daí, `balance < MIN_BALANCE` (115) é sempre falso: a checagem de crédito fica desligada até alguém chamar `/credits/reset`.
- **Rejeições fora do histórico e das métricas (TD-12).** O `return` antecipado de C3 (124–127) pula C7 (184–188).
- **`createdAt` é o instante da liquidação (TD-13).** Ver regra 15 da seção 5.
- **Timeout do provedor relatado como "unreachable" (TD-14).** Um provedor lento (`TimeoutError` aos 5 s) e um provedor fora do ar caem no mesmo `catch` (110–114), não têm nova tentativa e recebem a mesma mensagem.
- **Contrato `max_tokens` ignorado (TD-16).** O adapter envia `max_tokens: 1000` (84), mas o provider só lê `task_id` (provider 48) e devolve até 850 tokens de qualquer forma.
- **Regras que só existem em comentários (TD-27).** "A identidade do job vive apenas nos spans, nunca em labels de métricas" (159) é uma regra de cardinalidade que nada no código impõe. Os buckets do histograma (49–50) dependem da suposição "até ~6 s" do comentário, a mesma de H4.

## 8. Limitações desta leitura

- A leitura cobre os dois handlers e o contexto de módulo que eles usam. O gateway, o provider, o frontend e os Dockerfiles entraram apenas para testar as hipóteses H6–H9 e mapear as refatorações planejadas (TD-17 a TD-23).
- O comportamento das bibliotecas de instrumentação (por exemplo, o status dos spans HTTP criados pelo `instrumentation-http` e pelo `instrumentation-undici`) não foi derivado do código do projeto. Por isso, a regra 12 da seção 5 só afirma algo sobre o span de negócio `prepare-agent-context`.
- Defeitos encontrados não são corrigidos nas refatorações, que preservam o comportamento (PLANO.md, seção 1.5). Eles ficam no registro com um tratamento `fix/` separado.

## Referências

- LINGER, R. C.; MILLS, H. D.; WITT, B. I. *Structured Programming: Theory and Practice*. Addison-Wesley, 1979.
- BASILI, V. R.; SELBY, R. W. Comparing the Effectiveness of Software Testing Strategies. *IEEE Transactions on Software Engineering*, v. SE-13, n. 12, p. 1278–1296, 1987.
- ALVES, N. S. R. et al. Identification and management of technical debt: A systematic mapping study. *Information and Software Technology*, v. 70, p. 100–121, 2016.
- FOWLER, M. *Refactoring: Improving the Design of Existing Code*. 2. ed. Addison-Wesley, 2018.
