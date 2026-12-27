# Backend foundation (apps/api, apps/worker, packages/shared)

Shared infrastructure every feature reuses. Rules from `CLAUDE.md` apply: route handler → service → model,
zod from `packages/shared`, standard response shape, no secrets or PII in logs.

| #   | Helper                                 | File                                                                                           |
| --- | -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1   | Connection manager + transactions      | `apps/api/src/lib/db.ts`                                                                       |
| 2   | Base schema options + soft delete      | `apps/api/src/lib/base-schema.ts`                                                              |
| 3   | AppError hierarchy + `withApi` wrapper | `lib/errors.ts`, `lib/error-mapper.ts`, `lib/handler.ts`                                       |
| 4   | zod validation helpers                 | `lib/validation.ts`                                                                            |
| 5   | Logger, request id, redaction          | `lib/logger.ts`, `lib/request-context.ts`, `packages/shared/src/logging.ts`                    |
| 6   | Rate limiter, CORS, security headers   | `lib/rate-limit.ts`, `lib/cors.ts`, `lib/security-headers.ts`                                  |
| 7   | Pagination, sorting, filtering         | `lib/list-query.ts`, `lib/paginate.ts`, `packages/shared/src/pagination.ts`                    |
| 8   | NoSQL injection sanitizer              | `lib/sanitize.ts`                                                                              |
| 9   | Idempotency (webhooks)                 | `lib/idempotency.ts`, `models/idempotency-key.model.ts`                                        |
| 10  | Domain events + transactional outbox   | `events/*`, `models/outbox-event.model.ts`, `apps/worker/src/outbox/*`, `shared/src/outbox.ts` |

All paths for the API are under `apps/api/src/`. Tests sit next to each file (`*.test.ts`).

---

## A complete route in 30 lines

```ts
// apps/api/src/app/api/leads/route.ts
import { z } from 'zod';
import { LeadSourceSchema } from '@re-crm/shared';
import { withApi, reply, preflight } from '../../../lib/handler';
import { parseBody } from '../../../lib/validation';
import { leadService } from '../../../services/lead.service';

const CreateLead = z.object({ name: z.string().min(1).max(120), source: LeadSourceSchema });

export const OPTIONS = preflight();

export const POST = withApi(async ({ req, log }) => {
  const input = await parseBody(req, CreateLead); // 400 bad JSON / operators, 422 schema errors
  const lead = await leadService.create(input); // business rules live in the service
  log.info({ leadId: lead.id }, 'lead created'); // request id is attached automatically
  return reply(lead, { status: 201 });
});
```

Response: `{ "success": true, "data": {…}, "error": null }`. Failures:
`{ "success": false, "data": null, "error": { "code": "VALIDATION_FAILED", "message": "…", "details": […] } }`.

---

## 1. Connection manager (`lib/db.ts`)

- `connectDb()` returns one cached promise stored on `globalThis`. Next.js hot reload (module re-evaluation) and
  warm serverless invocations reuse the same pool; concurrent callers share one in-flight connect.
- A failed connect is **not** cached, so the next request retries.
- `pingDb()` → boolean (used by `/api/health`). `disconnectDb()` for tests/shutdown.
- `autoIndex` is on in development/test and **off in production** (build indexes in a migration step).

```ts
import { withTransaction } from '../lib/db';

await withTransaction(async ({ session, afterCommit }) => {
  const [lead] = await LeadModel.create([{ name }], { session, ordered: true }); // arrays + session need ordered:true
  await publishDomainEvent(tx, event, { destinations: ['meta_capi'] });
  afterCommit(() => cache.invalidate('leads')); // runs only if the transaction commits
});
```

`withTransaction` needs a replica set (Docker compose, Atlas, or the in-memory set used in tests). The driver may
**retry the callback** on transient errors: keep it free of external side effects and pass `session` to every query.
Hooks registered with `afterCommit` are reset on each retry and run once after the final commit; a failing hook is
logged, never thrown.

## 2. Base schema and plugins (`lib/base-schema.ts`)

| Feature         | How                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------ |
| Timestamps      | `createdAt` / `updatedAt` on every schema                                                                          |
| Optimistic lock | `optimisticConcurrency: true`: a stale `doc.save()` throws `VersionError` → API **409 `VERSION_CONFLICT`**         |
| Clean `toJSON`  | exposes `id`, hides `_id`, `__v`, `deletedAt`, `deletedBy`                                                         |
| Soft delete     | plugin: reads/updates skip deleted records; `softDelete(userId?)`, `restore()`, `.withDeleted()`, `.onlyDeleted()` |

```ts
import mongoose from 'mongoose';
import { createBaseSchema, createSoftDeleteSchema } from '../lib/base-schema';
import type { SoftDeleteModel } from '../lib/base-schema';

// Collection users can delete from the UI:
const schema = createSoftDeleteSchema<Lead>({ name: { type: String, required: true } });
schema.index({ stage: 1, deletedAt: 1, createdAt: -1 }); // document every index next to the model
export const LeadModel = mongoose.model<Lead, SoftDeleteModel<Lead>>('Lead', schema);

const lead = await LeadModel.findById(id); // never returns deleted records
await lead?.softDelete(actorId);
await LeadModel.find().withDeleted(); // admin/audit screens
await LeadModel.find().onlyDeleted(); // trash view
await lead?.restore();

// Collection with no user deletes (logs, outbox, keys):
const plain = createBaseSchema<Thing>({ name: String });
```

Notes: `aggregate()` gets a leading `$match: { deletedAt: null }` (use `.option({ withDeleted: true })` to skip; a
pipeline starting with `$geoNear` must add its own handling). Version checks only apply to `save()`; `updateOne` is
atomic but unversioned.

## 3. Errors and the route wrapper

`lib/errors.ts` (all extend `AppError`; messages never include user data):

| Class                     | Status | Default code                     |
| ------------------------- | ------ | -------------------------------- |
| `BadRequestError`         | 400    | `BAD_REQUEST`                    |
| `UnauthorizedError`       | 401    | `UNAUTHORIZED`                   |
| `ForbiddenError`          | 403    | `FORBIDDEN`                      |
| `NotFoundError`           | 404    | `NOT_FOUND`                      |
| `ConflictError`           | 409    | `CONFLICT`                       |
| `ValidationError`         | 422    | `VALIDATION_FAILED`              |
| `TooManyRequestsError(s)` | 429    | `RATE_LIMITED` (+ `Retry-After`) |
| `InternalError`           | 500    | `INTERNAL_ERROR`                 |
| `ServiceUnavailableError` | 503    | `SERVICE_UNAVAILABLE`            |

Codes live in `ERROR_CODES` (`packages/shared`) so the frontend can switch on them.

`withApi(handler, options?)` does, in order: request id → request logger → rate limit → handler → envelope; then adds
CORS, security headers, `X-Request-Id`, `RateLimit-*`, `Cache-Control: no-store`. `toAppError` also maps for you:

| Thrown                        | Response                                                    |
| ----------------------------- | ----------------------------------------------------------- |
| `ZodError`                    | 422 `VALIDATION_FAILED`, `details: [{path, code, message}]` |
| mongoose `ValidationError`    | 422, `details: [{path, code}]` (no values)                  |
| mongoose `VersionError`       | 409 `VERSION_CONFLICT`                                      |
| Mongo duplicate key (11000)   | 409 `DUPLICATE_KEY`, `details: {fields: ['email']}`         |
| mongoose `CastError` (bad id) | 400                                                         |
| anything else / `ConfigError` | 500 generic message; the real error is logged only          |

```ts
export const GET = withApi<{ id: string }>(async ({ params }) => {
  const { id } = parseParams(params, z.object({ id: ObjectIdString }));
  const lead = await leadService.get(id);
  if (!lead) throw new NotFoundError('Lead not found'); // → 404 envelope
  return lead;
});

// Options: custom rate limit, or none (health checks)
export const POST = withApi(handler, {
  rateLimit: { limit: 10, windowMs: 60_000 },
  rateLimitKey: 'leads:create',
});
```

## 4. Validation (`lib/validation.ts`)

```ts
const body = await parseBody(req, Schema); // JSON, size-limited (MAX_BODY_BYTES), operator-sanitized, then zod
const query = parseQuery(
  req,
  z.object({ q: z.string().optional(), n: z.coerce.number().default(10) }),
);
const { id } = parseParams(params, z.object({ id: z.string().length(24) }));
```

Invalid JSON → 400 `INVALID_JSON`; too large → 400 `PAYLOAD_TOO_LARGE`; operators → 400
`NOSQL_OPERATOR_REJECTED`; schema errors → 422. Repeated query keys become arrays. Put schemas in `packages/shared`
so the frontend validates with the same code.

## 5. Logger, request id, redaction (`lib/logger.ts`)

```ts
// inside withApi: ctx.log already carries { requestId, method, path }
log.info({ leadId }, 'stage changed');
// outside a request:
import { logger, requestLogger } from '../lib/logger';
logger.warn({ errorName: err.name }, 'sync failed'); // log error NAMES, not messages with user data
```

- Inbound `X-Request-Id` (8–64 chars `A-Za-z0-9._-`) is reused for tracing; anything else is replaced by a UUID.
  The id is returned in the `X-Request-Id` response header.
- `REDACT_PATHS` (shared with the worker) censors `password`, `token`, `accessToken`, `refreshToken`, `secret`,
  `apiKey`, `authorization`, `cookie`, `phone`, `phoneNumber`, `mobile`, `email` at the top level and up to 3 levels
  deep, plus request `authorization`/`cookie`/`set-cookie` headers. Redaction is key-based: do **not** interpolate
  phones or emails into message strings. Access logs record the path, never the query string.
- `LOG_LEVEL` controls verbosity (`silent` in tests).

## 6. Rate limiting, CORS, security headers

**Rate limiter** (`lib/rate-limit.ts`): `RateLimiter` is an interface (`consume(key, {limit, windowMs})`).
`MemoryRateLimiter` (default) is per process with bounded memory. For several instances, implement the interface
with Redis (`INCR` + `PEXPIRE`) and call `setRateLimiter(new RedisRateLimiter(...))` at startup; no route changes.
Default rule from `RATE_LIMIT_LIMIT` / `RATE_LIMIT_WINDOW_MS` per route + client IP. The client IP comes from
`X-Forwarded-For` **only** when `TRUST_PROXY=true`; otherwise that header is ignored (it is spoofable).
429 responses include `Retry-After`.

**CORS** (`lib/cors.ts`): `CORS_ALLOWED_ORIGINS=https://app.example.com,http://localhost:3000`. Exact string match
only (config rejects `*`, paths and malformed origins at startup). Allowed origins get
`Access-Control-Allow-Origin` + credentials; others get no CORS headers. Add `export const OPTIONS = preflight();`
to routes browsers call cross-origin. The web app proxies `/api/*` same-origin, so it needs no CORS in development.

**Security headers** (`lib/security-headers.ts`), on every API response: `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`,
`Permissions-Policy`, `Strict-Transport-Security`, `Cross-Origin-Resource-Policy: same-site`, `Cache-Control: no-store`.

## 7. Pagination, sorting, filtering (`lib/list-query.ts`, `lib/paginate.ts`)

Client query: `?page=2&pageSize=20&sort=-createdAt,name&filter[stage]=new,won&filter[score][gte]=50`.

```ts
const leadList: ListQueryConfig = {
  sortable: ['createdAt', 'name'], // whitelist: anything else → 422
  defaultSort: '-createdAt',
  maxPageSize: 100,
  filterable: {
    stage: { type: 'enum', values: LEAD_STAGES }, // eq, or a comma list → $in
    score: { type: 'number', ops: ['gte', 'lte'] }, // ranges only when listed
    owner: { type: 'objectId' },
    createdAt: { type: 'date', ops: ['gte', 'lte'] },
  },
};

export const GET = withApi(async ({ req }) => {
  const query = buildListQuery(new URL(req.url).searchParams, leadList);
  // trusted scoping (tenant, ownership, RBAC) goes in baseFilter and can never be overridden by the client
  return paginate(LeadModel, query, { ownerId: actor.id }, { lean: true });
  // → { items, page, pageSize, total, totalPages }
});
```

Types: `string | number | boolean | date | objectId | enum`; ops: `eq in gt gte lt lte` (default `eq`, `in`).
Sorting always appends `_id` as a tie-breaker so pages never repeat or skip rows. Client input never becomes a
Mongo operator or field name; `filter[$ne]`, dotted names and `__proto__` are rejected (400), unknown fields/ops
(422). Frontend: `PaginationParamsSchema` and `Paginated<T>` in `packages/shared`.

## 8. NoSQL injection sanitizer (`lib/sanitize.ts`)

`assertNoOperators(value)` rejects (400 `NOSQL_OPERATOR_REJECTED`, the offending key is never echoed) any object key:
starting with or containing `$` (`$ne`, `$where`, `$regex`, `$expr`, `$function`, `$$ROOT`…), containing `.`
(path injection), a null byte, or named `__proto__` / `constructor` / `prototype`; and structures deeper than 12
levels or with more than 5000 keys. String **values** such as `"$500.00"` are allowed because only keys can become
operators. `parseBody`, `parseQuery`, `parseParams` and `buildListQuery` call it for you; call it directly for
other untrusted objects (webhook payloads). Mongoose casting still applies on top.

## 9. Idempotency for webhooks (`lib/idempotency.ts`)

```ts
export const POST = withApi(async ({ req }) => {
  const raw = await req.text();
  const key = getIdempotencyKey(req, 'x-event-id'); // or derive from the payload, e.g. Meta leadgen_id
  const result = await runIdempotent(
    { scope: 'meta-leadgen', key, requestHash: hashRequest(raw) },
    async () => {
      const lead = await leadService.createFromWebhook(JSON.parse(raw));
      return { status: 201, data: { leadId: lead.id } };
    },
  );
  return reply(result.data, {
    status: result.status,
    headers: result.replayed ? { 'Idempotent-Replayed': 'true' } : {},
  });
});
```

| Situation                            | Result                                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------------------------- |
| first request                        | runs `fn`, stores the response                                                                |
| duplicate while the first is running | waits up to `waitMs` (3 s) then returns the stored result, else 409 `IDEMPOTENCY_IN_PROGRESS` |
| duplicate after completion           | stored response, `fn` not run                                                                 |
| same key, different body             | 422 `IDEMPOTENCY_KEY_REUSED`                                                                  |
| `fn` throws                          | key released, the provider's retry runs again                                                 |
| first request crashed                | after `lockMs` (30 s) exactly one other request takes over                                    |

Mechanism: a unique `{scope, key}` insert is the atomic lock; a TTL index removes keys after `ttlMs` (24 h).
Delivery is at-least-once in one corner (crash after `fn` finished, before the result was stored): make the side
effect itself idempotent (e.g. upsert by external id). Verify webhook signatures before calling this (later step).

## 10. Domain events and the transactional outbox

Two channels, one call:

| Channel            | For                                       | Guarantee                                                                             |
| ------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------- |
| `eventBus`         | internal side effects (cache, UI push)    | in-process, **after commit** only; a failing listener is logged and isolated          |
| `OutboxEvent` rows | anything reaching Meta / WhatsApp / email | written **in the same transaction** as the data; delivered by the worker with retries |

```ts
import { createDomainEvent } from '../events/domain-event';
import { publishDomainEvent } from '../events/outbox';
import { eventBus } from '../events/event-bus';

// service layer
await withTransaction(async (tx) => {
  const [lead] = await LeadModel.create([{ name, stage: 'new' }], {
    session: tx.session,
    ordered: true,
  });
  await publishDomainEvent(
    tx,
    createDomainEvent({
      type: 'lead.created',
      aggregateType: 'lead',
      aggregateId: String(lead._id),
      payload: { leadId: String(lead._id), source }, // ids and stage names only: NO phone/email
      correlationId: requestId,
    }),
    { destinations: ['meta_capi'] }, // consent is checked by the worker handler before sending
  );
});
// If anything in the callback throws, neither the lead nor the outbox row exists.

eventBus.on('lead.created', async (e) => cache.invalidate(`lead:${e.aggregateId}`)); // register at startup
```

`OutboxEvent` (collection `outboxevents`): `type, destination, aggregateType, aggregateId, payload, status
(pending|processing|done|failed), attempts, maxAttempts (8), nextAttemptAt, lockedUntil, lockedBy, lastError,
processedAt, dedupeKey, correlationId`. One row per destination. `dedupeKey` (`<eventId or custom>:<destination>`,
unique) makes publishing idempotent; it uses an upsert so a duplicate never aborts the surrounding transaction.
Indexes: `{status,nextAttemptAt}` (claim), `{status,lockedUntil}` (crash recovery), `{dedupeKey}` unique,
`{aggregateType,aggregateId}`, partial TTL on `processedAt` for `status: done` (30 days).

**Worker consumer** (`apps/worker/src/outbox/consumer.ts`, started from `apps/worker/src/index.ts`):

```ts
const consumer = createOutboxConsumer(config, log);
consumer.register('meta_capi', async (event) => {
  // 1. load the lead, 2. verify consent (throw PermanentOutboxError if missing),
  // 3. call Meta with event.dedupeKey as the provider idempotency key
});
consumer.start(); // consumer.stop() on shutdown; consumer.drain() in tests
```

- Atomic claim via `findOneAndUpdate` (pending and due, or processing with an expired lock) → several workers never
  take the same event; only destinations with a registered handler are claimed.
- Failure → `pending` again with `nextAttemptAt = now + backoff`, where backoff = `min(cap, base·2^(attempt-1))` with
  equal jitter (`OUTBOX_BACKOFF_BASE_MS`, `OUTBOX_BACKOFF_CAP_MS`). After `maxAttempts`, or on
  `PermanentOutboxError`, the event is `failed` and kept for inspection.
- `lastError` is `Name: message` with emails/phone numbers stripped and truncated. Handlers have a timeout (90 % of
  `OUTBOX_LOCK_MS`). Handlers must be idempotent (at-least-once delivery).
- `RetryLaterOutboxError` puts the event back for a given time without using up an attempt (rate limits).
- Registered: `meta_leadgen` (import a Meta lead) and `email` (Meta token alerts), see
  [meta-leadgen.md](meta-leadgen.md). `meta_capi` and WhatsApp arrive in later steps; their rows wait.

---

## Configuration added in this step

| Variable                  | App    | Default   | Purpose                                         |
| ------------------------- | ------ | --------- | ----------------------------------------------- |
| `CORS_ALLOWED_ORIGINS`    | api    | (none)    | exact origins, comma separated                  |
| `TRUST_PROXY`             | api    | `false`   | trust `X-Forwarded-For` for client IP           |
| `RATE_LIMIT_LIMIT`        | api    | `100`     | requests per window per route + IP              |
| `RATE_LIMIT_WINDOW_MS`    | api    | `60000`   | window length                                   |
| `MAX_BODY_BYTES`          | api    | `1048576` | JSON body size limit                            |
| `OUTBOX_MAX_ATTEMPTS`     | api    | `8`       | default attempts per outbox event               |
| `OUTBOX_POLL_INTERVAL_MS` | worker | `1000`    | idle polling interval                           |
| `OUTBOX_LOCK_MS`          | worker | `60000`   | lock lifetime before another worker may reclaim |
| `OUTBOX_BACKOFF_BASE_MS`  | worker | `5000`    | first retry delay (before jitter)               |
| `OUTBOX_BACKOFF_CAP_MS`   | worker | `3600000` | maximum retry delay                             |

## Running the tests

`pnpm test` (all packages). DB tests share one in-memory MongoDB **replica set** per package (so transactions work);
the first run downloads a MongoDB binary (pinned to 7.0.14 for older Windows machines; override with `MONGOMS_VERSION`).
Coverage thresholds (80 % lines/statements/functions) fail the run if they drop.
