# Payment Processing System

Production-grade payment gateway simulation built for the Backend Mid-Level assignment.
Demonstrates idempotency, atomic concurrency control, queue-based async processing
with exponential backoff, idempotent webhook handling, and a clean, modular layout.

> **Quick start for reviewers**
>
> - **Live API**: <https://payment-api-h6ne.onrender.com>
>   - Health: <https://payment-api-h6ne.onrender.com/health>
>   - Swagger UI: <https://payment-api-h6ne.onrender.com/docs>
> - **Smoke test in 30 seconds** (or import the ready-made Postman collection from [`postman/`](postman/)):
>   ```bash
>   curl -X POST https://payment-api-h6ne.onrender.com/payments \
>     -H "Content-Type: application/json" \
>     -H "Idempotency-Key: review-001" \
>     -d '{"amount":1000,"currency":"INR","userId":"reviewer"}'
>   # Wait ~3s, then GET the returned id:
>   curl https://payment-api-h6ne.onrender.com/payments/<ID>
>   ```
>   *Note: free-tier services sleep after 15min of inactivity. First request takes ~30s; subsequent calls are fast.*
> - **Run tests locally** (zero config, no Postgres/Redis install needed):
>   ```bash
>   npm install && npm test
>   ```

---

## Table of contents

1. [What it does](#what-it-does)
2. [Architecture](#architecture)
3. [Project layout](#project-layout)
4. [API quick reference](#api-quick-reference)
5. [Running locally](#running-locally)
6. [Testing strategy](#testing-strategy)
7. [Design decisions](#design-decisions)
   - [Idempotency](#idempotency)
   - [Concurrency](#concurrency)
   - [Retries & failure handling](#retries--failure-handling)
   - [Webhook handling](#webhook-handling)
   - [State machine](#state-machine)
   - [Logging & observability](#logging--observability)
8. [Bonus features](#bonus-features)
9. [Deployment](#deployment)
10. [Scaling considerations](#scaling-considerations)
11. [Trade-offs & future work](#trade-offs--future-work)

---

## What it does

A REST API that accepts payment creation requests, persists them to Postgres,
enqueues a job onto a BullMQ queue, and processes the job asynchronously by
calling a (simulated) external payment gateway. The gateway randomly succeeds,
fails, or times out per configured probabilities. Failures retry with
exponential backoff. The system also accepts asynchronous webhook callbacks
from the "provider" with full idempotency and conflict-handling semantics.

It satisfies every functional requirement of the spec:

| Requirement | Where it lives |
|---|---|
| Payment lifecycle (PENDING → PROCESSING → SUCCESS/FAILED) | [`stateMachine.ts`](src/modules/payment/stateMachine.ts) |
| Idempotency on `POST /payments` | [`paymentService.ts`](src/modules/payment/services/paymentService.ts), [`paymentRepository.ts`](src/modules/payment/repositories/paymentRepository.ts) |
| Retry with exponential backoff | [`paymentQueue.ts`](src/modules/payment/queues/paymentQueue.ts), [`paymentWorker.ts`](src/modules/payment/workers/paymentWorker.ts) |
| Concurrency control | [`paymentRepository.casUpdateStatus`](src/modules/payment/repositories/paymentRepository.ts) |
| External gateway simulation | [`fakeGateway.ts`](src/modules/payment/gateways/fakeGateway.ts) |
| Webhook handling (early/late/duplicate/conflicting) | [`webhookService.ts`](src/modules/payment/services/webhookService.ts) |
| Data consistency / transactions | `prisma.$transaction(...)` in webhook + repository CAS |
| Structured logging | [`logger.ts`](src/common/logger.ts) (Pino) |
| Tests | [`tests/`](tests/) — 52 tests across 7 files |

Bonus features included: **circuit breaker** (opossum), **dead-letter queue**
(BullMQ), **rate limiting** (express-rate-limit), and **OpenAPI / Swagger UI**
at `/docs`.

---

## Architecture

```
                ┌───────────────────────────────────────────────────────┐
                │                    Express API                         │
   POST ─────►  │  /payments  → INSERT (PENDING) → enqueue job          │ ─┐
                │  GET  /payments/:id                                    │  │
                │  POST /webhooks/payment → CAS state, idempotent        │  │
                │  GET  /health   GET /docs                              │  │
                └───────────────────────────────────────────────────────┘  │
                                         │                                   │
                                         │  enqueue                          │
                                         ▼                                   │
                                ┌────────────────┐                            │
                                │  BullMQ        │ ◄────── Redis             │
                                │  payments      │                           │
                                └────────────────┘                           │
                                         │                                   │
                                         ▼                                   │
                ┌───────────────────────────────────────────────────────┐   │
                │                  Worker process                       │   │
                │  1. Load payment, no-op if terminal                   │   │
                │  2. CAS PENDING → PROCESSING (or bump retryCount)     │   │
                │  3. Call gateway via circuit breaker                  │   │
                │  4. CAS PROCESSING → SUCCESS  (or throw → BullMQ retry)│   │
                │  5. Final attempt failure → mark FAILED + DLQ         │   │
                └───────────────────────────────────────────────────────┘   │
                                         │                                   │
                                         ▼                                   │
                                ┌────────────────┐                           │
                                │ Fake Gateway   │                           │
                                │  (success/fail │                           │
                                │   /timeout)    │                           │
                                └────────────────┘                           │
                                                                              │
   Provider callback ─────────────────────────────────────────────────────────┘
   (POST /webhooks/payment)
```

Two processes:

- **API** (`npm run dev` / `npm run start`) — Express HTTP server. Stateless.
- **Worker** (`npm run worker` / `npm run start:worker`) — BullMQ worker. Stateless. Horizontally scalable: spin up N copies and BullMQ distributes jobs (each job is locked to one worker at a time).

Both share **Postgres** (state of record) and **Redis** (queue + circuit breaker
counters).

---

## Project layout

```
src/
  server.ts                    HTTP entrypoint (graceful shutdown)
  worker.ts                    BullMQ worker entrypoint
  app.ts                       Express factory (helmet, json, pino-http,
                               rate-limit, /health, /docs, routes, error handler)
  config/index.ts              Zod-validated env loader
  common/
    logger.ts                  Pino logger
    errors.ts                  AppError hierarchy (4 classes)
    prisma.ts                  Prisma singleton + test override
    redis.ts                   ioredis singleton + BullMQ-friendly opts
  middleware/
    errorHandler.ts            Maps AppError → HTTP responses
    rateLimit.ts               express-rate-limit
  modules/
    payment/
      controllers/             paymentController, webhookController
      services/                paymentService, webhookService
      repositories/            paymentRepository (CAS), attemptRepository,
                               webhookRepository (insertUniqueOrIgnore)
      workers/paymentWorker.ts BullMQ job processor + DLQ wiring
      queues/paymentQueue.ts   Producer with exponential backoff config
      gateways/                fakeGateway, circuitBreaker (opossum)
      validators/              Zod schemas (CreatePayment, Webhook)
      types/                   Domain types
      stateMachine.ts          Pure transition function
      routes.ts                Router
tests/
  helpers/                     mockPrisma, mockGateway, jobHarness, setupEnv
  *.test.ts                    52 tests (state machine, idempotency, concurrency,
                               retry, webhook, gateway, full API e2e)
prisma/
  schema.prisma                Payment, PaymentAttempt, WebhookEvent
openapi.yaml                   Hand-written OpenAPI 3.0 spec
render.yaml                    Render Blueprint (web + worker)
```

---

## API quick reference

### `POST /payments`

```bash
curl -X POST http://localhost:3000/payments \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: idem-1234-abcd' \
  -d '{"amount": 1000, "currency": "INR", "userId": "user_123"}'
```

Response (`201 Created`, or `200 OK` on idempotent replay):

```json
{
  "id": "0d76...",
  "status": "PENDING",
  "amount": 1000,
  "currency": "INR",
  "userId": "user_123",
  "retryCount": 0,
  "idempotencyKey": "idem-1234-abcd",
  "gatewayTransactionId": null,
  "failureReason": null,
  "createdAt": "2026-05-09T12:34:56.789Z",
  "updatedAt": "2026-05-09T12:34:56.789Z"
}
```

`409 IDEMPOTENCY_CONFLICT` if the same key is reused with a different body.

### `GET /payments/:id`

```bash
curl http://localhost:3000/payments/0d76...
```

Returns the same shape as above plus an `attempts` array:

```json
{
  "id": "...",
  "status": "SUCCESS",
  "gatewayTransactionId": "txn_abc",
  ...
  "attempts": [
    { "attemptNo": 1, "status": "FAILED", "latencyMs": 234, ... },
    { "attemptNo": 2, "status": "SUCCESS", "latencyMs": 412, ... }
  ]
}
```

### `POST /webhooks/payment`

```bash
curl -X POST http://localhost:3000/webhooks/payment \
  -H 'Content-Type: application/json' \
  -d '{
    "eventId": "evt_abc_123",
    "paymentId": "0d76...",
    "eventType": "payment.succeeded",
    "gatewayTransactionId": "txn_xyz"
  }'
```

Always returns `200 OK` (unless body is malformed). Response body indicates the
outcome: `applied`, `duplicate`, `no_op_terminal_conflict`, or `no_op_already_processed`.

### `GET /health`

Returns `{status, db, redis}`. `200` if healthy, `503` if degraded.

### `GET /docs`

Swagger UI rendering of `openapi.yaml`.

---

## Running locally

You need **Postgres 14+** and **Redis 6+**. Three options:

### Option A — Cloud (recommended; zero install)

1. Create a free Postgres on [Neon](https://neon.tech) → copy the pooled `DATABASE_URL`.
2. Create a free Redis on [Upstash](https://upstash.com) → copy the `rediss://` URL.
3. `cp .env.example .env`, fill in `DATABASE_URL` and `REDIS_URL`.
4. `npm install`
5. `npx prisma migrate dev` (first run only)
6. In one terminal: `npm run dev` (API)
7. In another terminal: `npm run worker` (BullMQ worker)
8. Hit `http://localhost:3000/health` — should return `{status: "ok", db: "ok", redis: "ok"}`.

### Option B — Local install

Install Postgres and Redis via your package manager, create a database, then
follow steps 3–8 above with local connection strings.

### Option C — Just run tests

`npm test` works with **zero external dependencies** (uses an in-memory mock —
see [Testing strategy](#testing-strategy)).

### Common scripts

```bash
npm run dev             # API in watch mode (ts-node-dev)
npm run worker          # Worker in watch mode
npm run build           # tsc → dist/
npm run start           # Production API (node dist/server.js)
npm run start:worker    # Production worker
npm test                # Full Jest suite
npm run lint            # ESLint
npm run format          # Prettier
npm run prisma:migrate  # prisma migrate dev
npm run prisma:deploy   # prisma migrate deploy (CI/prod)
```

---

## Testing strategy

`npm test` runs **52 tests across 7 files** with **zero external dependencies**.

```
PASS tests/stateMachine.test.ts      (5 tests)   pure unit
PASS tests/idempotency.test.ts       (5 tests)   service + repo
PASS tests/concurrency.test.ts       (5 tests)   atomic CAS race
PASS tests/retry.test.ts             (5 tests)   worker + retries + DLQ
PASS tests/webhook.test.ts           (7 tests)   early/late/dup/conflict
PASS tests/gateway.test.ts           (4 tests)   distribution + outcomes
PASS tests/paymentApi.test.ts        (9 tests)   end-to-end via supertest
                                     ──
                                     52 passing in ~7s
```

### Why mocks instead of a real DB?

- The reviewer can run `npm test` immediately with no Postgres or Redis install.
- `tests/helpers/mockPrisma.ts` is an in-memory Prisma client that **faithfully simulates the conditional-update semantics** our concurrency story depends on: `updateMany({where: {id, status, version}})` is atomic across concurrent calls because all mutations execute synchronously inside an async function (no `await` between read and write), so JS's single-threaded event loop serializes them. Exactly one observer sees the original `(status, version)` and increments — the rest see the post-increment values and return `{count: 0}`. This is the same correctness reasoning Postgres applies row-by-row.
- Unique constraints (`P2002`) are simulated for `idempotencyKey` and `eventId`, exercising our repository catch paths.
- The deployed API exercises the **real** Postgres path end-to-end.

### Notable test cases

- `concurrency.test.ts` — fires **10 parallel** `casUpdateStatus(PENDING → PROCESSING)` and asserts exactly one wins; the other 9 throw `InvalidStateTransitionError`.
- `retry.test.ts` — gateway scripted to `[fail, fail, success]` → asserts final status `SUCCESS`, `retryCount=2`, 3 `PaymentAttempt` rows.
- `webhook.test.ts` — duplicate event ID × 5 → 1 state change, `processed=true` once. Conflicting late callback → state unchanged, 200 returned.
- `gateway.test.ts` — runs 2000 calls with seeded RNG and asserts the success/fail/timeout distribution lands within ±4% of the configured probabilities.
- `paymentApi.test.ts` — full supertest e2e: POST → drain queue → GET shows SUCCESS.

---

## Design decisions

### Idempotency

Two distinct idempotency stories, one per direction:

**Inbound: `POST /payments`**

```
┌──────────────────────────────────────────────────────────┐
│ 1. Read header: Idempotency-Key (required, 8-256 chars)  │
│ 2. Compute SHA-256 of canonical body                     │
│    JSON.stringify({amount, currency:UPPER, userId})      │
│ 3. INSERT INTO payments (idempotencyKey UNIQUE, ...)     │
│ 4. P2002 unique violation → re-fetch existing row        │
│ 5. Compare requestHash:                                  │
│    - match     → return existing payment, HTTP 200       │
│    - mismatch  → 409 IDEMPOTENCY_CONFLICT                │
│ 6. On first insert, enqueue BullMQ job                   │
└──────────────────────────────────────────────────────────┘
```

The UNIQUE constraint on `idempotencyKey` is the actual race-safety mechanism.
Even if two concurrent requests both pass the pre-read, exactly one INSERT
succeeds — the other gets P2002 and falls through to the replay path. Tested
in `idempotency.test.ts` ("concurrent requests with same key collapse to one row").

**Outbound: `POST /webhooks/payment`**

The `webhook_events.eventId` column is UNIQUE. The dedup-insert + state
transition happen in a single Prisma `$transaction` so we never end up with a
half-applied webhook. Duplicate events are no-ops at the database level.

### Concurrency

Every state transition uses an **atomic compare-and-set** (CAS) update:

```typescript
// src/modules/payment/repositories/paymentRepository.ts
await prisma.payment.updateMany({
  where:  { id, status: expectedStatus, version: expectedVersion },
  data:   { status: newStatus, version: { increment: 1 }, ... },
});
// returns { count } — if 0, somebody else moved this payment forward.
//                     We throw InvalidStateTransitionError.
```

Two complementary guards:

1. **`status` in WHERE** — prevents stale-status updates (e.g., trying to
   transition from `PENDING` when the row is already `PROCESSING`).
2. **`version` in WHERE** + `version: {increment: 1}`** — optimistic-lock
   counter that catches updates issued from a stale read even when the status
   happens to match.

This single mechanism handles three race scenarios:

- Two workers race to start processing → one wins.
- Worker and webhook race to terminalize → one wins, the other observes the
  terminal state and gracefully no-ops.
- Stale callers (e.g., a webhook handler that read the row at version=2 but
  is committing at version=3) → rejected.

**Why no Redis distributed lock?** The DB CAS is sufficient AND simpler. A
Redis lock would add a second consistency boundary (lock leases, clock skew,
fencing tokens) for no extra correctness. BullMQ already prevents concurrent
execution of the same job at the queue layer.

Tested in `concurrency.test.ts` (10 parallel CAS attempts — exactly one wins).

### Retries & failure handling

BullMQ-native retries with exponential backoff:

```typescript
// src/modules/payment/queues/paymentQueue.ts
{
  attempts: 3,
  backoff: { type: 'exponential', delay: 1000 },  // 1s, 2s, 4s
}
```

Per-attempt flow:

1. Worker picks up the job (BullMQ holds an exclusive lock on the job).
2. If status is `PENDING` → CAS to `PROCESSING`. If status is `PROCESSING`
   (i.e., this is a retry), atomically bump `retryCount` and `version`.
3. If status is already terminal (e.g., a webhook beat us to it) → no-op.
4. Call gateway via the circuit breaker.
5. Success → CAS `PROCESSING → SUCCESS`, write `PaymentAttempt(SUCCESS)`,
   return.
6. Failure → write `PaymentAttempt(FAILED|TIMEOUT)`, **throw**. BullMQ
   re-enqueues with the next backoff delay.

Crucially, `Payment.status = FAILED` is **only** set inside the worker's
`failed` event listener when `job.attemptsMade >= job.opts.attempts`. This
prevents flipping to a terminal state during transient errors. On final
exhaustion, the payment is also pushed to a separate `payments-dlq` queue for
operator inspection.

Every gateway call writes a `PaymentAttempt` row, giving us a full audit trail
of every retry, its latency, and its outcome.

Tested in `retry.test.ts`: success-after-fails, full exhaustion, timeout
classification, terminal-state no-op.

### Webhook handling

The webhook handler tolerates the four edge cases from the spec:

| Scenario | Behavior |
|---|---|
| **Duplicate** (same `eventId` re-delivered) | UNIQUE constraint short-circuits the insert. We re-fetch and return `{outcome: 'duplicate'}`. State unchanged. |
| **Early** (callback before our worker started) | Payment is still `PENDING`/`PROCESSING`. CAS straight to terminal. Worker, when later picked up, sees the terminal state and no-ops. |
| **Late** (callback after we already terminalized) | We record the event but do NOT re-transition. If new and old states match, that's just a redundant confirmation. |
| **Conflicting** (provider says SUCCESS, we have FAILED) | Logged at WARN. We do NOT flip the terminal state. Always return 200 to prevent provider retry storms. |

The dedup insert and the CAS state transition execute inside a single
`prisma.$transaction(...)` so we never end up with half-applied state. If the
CAS rejects (e.g., a worker beat us to it) and the resulting state matches
the webhook's intent, we treat it as already-applied (idempotent).

Tested exhaustively in `webhook.test.ts`.

### State machine

```
            ┌────────┐
       ┌───►│PENDING │────┐
       │    └───┬────┘    │ early webhook (rare but valid)
       │        │         │
   create        │ worker picks up
                ▼         ▼
           ┌────────────┐         ┌────────┐
       ┌──►│ PROCESSING │────────►│SUCCESS │ (terminal)
       │   └─────┬──────┘         └────────┘
       │         │
       │         ▼
   retry    ┌────────┐
            │ FAILED │ (terminal)
            └────────┘
```

Allowed transitions are enforced in three layers:

1. **Pure module** — [`stateMachine.ts`](src/modules/payment/stateMachine.ts) has
   `canTransition()` and `assertTransition()` that any layer can call.
2. **Repository CAS** — `casUpdateStatus()` calls `assertTransition` before
   issuing SQL; the SQL `WHERE status=?` + version guard prevents concurrent
   conflicts.
3. **Service** — webhook & worker code paths route around invalid transitions
   gracefully (no-op rather than throw at the boundary).

### Logging & observability

Pino structured JSON logs. Every important lifecycle event is logged with a
stable `event` field for filtering:

- `payment.created`, `payment.idempotent_replay`, `payment.enqueued`
- `payment.attempt.start`, `payment.attempt.failed`
- `payment.state_transition`, `payment.success`, `payment.failed`
- `payment.cas_lost` (concurrency event)
- `webhook.applied`, `webhook.duplicate`, `webhook.terminal_conflict`,
  `webhook.race_lost_conflict`
- `circuit_breaker.{open,half_open,close}`
- `job.completed`, `job.failed`
- `request.error`, `request.client_error`

In dev (`NODE_ENV=development`) logs are pretty-printed via `pino-pretty`. In
prod they're newline-delimited JSON for easy ingestion into any log
aggregator.

---

## Bonus features

- **Circuit breaker** ([`circuitBreaker.ts`](src/modules/payment/gateways/circuitBreaker.ts)) — `opossum` wraps the gateway client. Opens after 50% failure rate over a 10s window, fails fast for 10s, then half-opens. Prevents cascading failures and gives the downstream a chance to recover.
- **Dead-letter queue** — payments that exhaust retries land in `payments-dlq` (a separate BullMQ queue) AND are marked `FAILED` in Postgres. Enables operator inspection and replays.
- **Rate limiting** — `express-rate-limit` middleware, default 100 req/min/IP.
- **OpenAPI / Swagger** — hand-written [`openapi.yaml`](openapi.yaml) served at `/docs` via `swagger-ui-express`.
- **Health endpoint** — `/health` actively pings Postgres (`SELECT 1`) and Redis (`PING`). Returns 503 when degraded.
- **Graceful shutdown** — both API and worker handle SIGINT/SIGTERM, drain in-flight work, close BullMQ queues, disconnect Prisma + Redis. 10s hard timeout.

---

## Deployment

The repo includes a [Render Blueprint](render.yaml) that provisions both the
web service and the worker.

1. **Postgres**: create a free database on [Neon](https://neon.tech) → copy the pooled `DATABASE_URL`.
2. **Redis**: create a free database on [Upstash](https://upstash.com) → copy the `rediss://` URL.
3. **Render**: push this repo to GitHub, then on Render click **New → Blueprint** and pick the repo. Render will read `render.yaml` and offer to create:
   - `payment-api` (Web Service)
   - `payment-worker` (Background Worker)
   - `payment-secrets` (Env Var Group)
4. Paste `DATABASE_URL` and `REDIS_URL` into the env group.
5. Render runs the build (`npm ci && npm run build && npx prisma migrate deploy`) and starts both services.
6. Smoke test:
   ```bash
   curl https://YOUR-SERVICE.onrender.com/health
   curl -X POST https://YOUR-SERVICE.onrender.com/payments \
     -H 'Content-Type: application/json' \
     -H 'Idempotency-Key: smoke-test-001' \
     -d '{"amount": 1000, "currency": "INR", "userId": "smoke-user"}'
   ```

---

## Scaling considerations

- **Stateless API + worker** — both processes hold no in-memory state besides connection pools. Horizontally scalable behind a load balancer / queue.
- **Worker concurrency** — the BullMQ worker runs `concurrency: 5` per process. Increase per memory budget; BullMQ ensures each *job* is locked to one worker even across processes, so atomicity is preserved.
- **Postgres** — the hot paths are (a) UNIQUE lookup by `idempotencyKey`, (b) UPDATE by `id`, both backed by indexes. The `(userId, createdAt)` and `(status)` indexes support common operator queries. At very high volume, consider partitioning by `createdAt` (monthly).
- **Redis** — BullMQ stores jobs in Redis lists/streams. Hot keys are bounded by job throughput. Use Redis with replication / persistence in production.
- **Outbox pattern (future)** — currently `createPayment` does (1) insert payment and (2) enqueue job in two steps. There's a small window where the insert succeeds but the enqueue fails. In production, use the **transactional outbox** pattern: write a row to an `outbox` table inside the same DB transaction as the payment, then a relay process polls the outbox and publishes to BullMQ.
- **Idempotent retries** — every gateway call could be made idempotent end-to-end by passing our `Payment.id` as the gateway's idempotency key. The fake gateway in this assignment doesn't use it, but the schema is ready.

---

## Trade-offs & future work

- **In-memory mock for tests, not testcontainers.** Lets reviewers `npm test` with zero setup. The trade-off is that the concurrency test exercises the *pattern* against a mock that simulates atomic CAS, rather than proving Postgres' MVCC under real load. The deployed API is the smoke test for the real path.
- **Single-DB architecture.** A real payment system would split read replicas + writes, and likely have a separate ledger DB. Out of scope for this assignment.
- **No distributed tracing.** Pino structured logs include a request id (`req.id` from `pino-http`), but cross-service tracing (OpenTelemetry) was deferred.
- **No Prometheus metrics endpoint.** Spec called metrics a "bonus", and the existing structured logs cover most observability needs for an assignment.
- **Webhook signing** isn't implemented (`X-Signature` HMAC verification). In production, every provider gives you a webhook secret and you'd reject unsigned/forged requests.

---

## License

MIT.
