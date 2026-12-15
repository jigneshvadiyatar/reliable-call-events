# Software Requirements Specification (SRS)
## Reliable Call Events

**Version:** 1.0 | **Date:** 14 December 2026 | **Author:** Jignesh Vadiyatar  
**Purpose:** RANA AI Backend / Full-Stack Engineer practical assignment  
**Repository:** `reliable-call-events`  
**Status:** Implementation in progress; this document specifies intended behavior, not completed features.

## 1. Assignment and objectives

The founder requested a small service (any stack; Node/TypeScript + Postgres preferred) that receives call-completed webhooks from a phone-call provider. Events may arrive twice, late or out of order. The service must store each call exactly once, add usage per customer workspace, forward a signed webhook to each customer with retries, backoff, a dead-letter list and manual replay, and prove workspace A cannot read workspace B's data with a test.

Deliverable: GitHub repository with run instructions or short recording; approximately 10-minute live demo. Partially finished demo is acceptable if limitations and choices are explained. Interview: 15 December 2026, 15:00 IST; send the link by 13:00 IST (at least two hours before). The founder estimated 3–5 hours for the assignment. Prioritize a reliable, demonstrable MVP over extra features.

### 1.1 Scope

- Ingest authenticated, validated, mocked telephony call-completed events.
- Persist one immutable call per workspace/provider call ID; prevent duplicate usage and duplicate outbound jobs, including concurrent requests.
- Maintain lifetime call count and total duration in seconds for each workspace.
- Persist outgoing webhook jobs atomically with business data (transactional outbox).
- Deliver signed notifications asynchronously, with bounded retries, exponential backoff, dead-letter inspection and manual replay.
- Provide authenticated tenant-scoped calls, usage and delivery APIs.
- Supply reproducible automated tests and a local mock customer endpoint.

### 1.2 Out of scope

Real phone calls, AI agents, paid provider integrations, frontend, actual invoicing/payments, monthly billing, user registration, RBAC, cloud deployment, Redis, RabbitMQ, microservices, and an enterprise dashboard. Do not implement these unless requested. Production hardening ideas are documented separately.

### 1.3 Assumptions

- One logical telephony provider namespace per workspace. Provider identifiers are unique within that workspace, not necessarily globally.
- Only final `call.completed` events are supported. Distinct calls can arrive in any chronological order. A completed call is immutable; corrections/versioned call updates are outside this demo and conflicting data must not silently change usage.
- Exactly-once means one durable business effect per call, not exactly-once HTTP delivery. Outbound notifications are at-least-once attempts with bounded retries; receivers deduplicate using stable event IDs. Permanent receiver failure requires intervention.
- Workspace-specific provider and customer API keys are high-entropy and separate. Hashes are stored; outbound HMAC secrets must be recoverable for signing.
- Workspace webhook destinations are preconfigured trusted demo endpoints; no public endpoint registration API is required.

## 2. Existing project and environment

| Item | Selected configuration |
|---|---|
| Runtime | Node.js on Windows PowerShell; exact version not confirmed |
| Language | JavaScript ES modules (`type: module`); no TypeScript application code |
| Framework | Express.js |
| Database | PostgreSQL 16 Alpine in Docker under WSL |
| ORM | Prisma CLI 6.19.3; use matching `@prisma/client` version |
| Validation | Zod |
| Crypto | Built-in Node.js `crypto` |
| Worker | PostgreSQL-backed outbox polling; no additional message broker |
| Tests | Vitest + Supertest proposed; actual package versions to be verified |
| DB inspection | DBeaver on Windows |
| API port | 3000 (proposed/default) |
| DB host mapping | `127.0.0.1:5542:5432` (5432 host port is used by SeatSync) |
| Database | `reliable_call_events` |

Current progress reported by developer: repository/project initialization, dependency setup, Docker database and DBeaver connection completed; Prisma tables marked verified. Prisma CLI output confirmed version 6.19.3 and initial multiline `@relation()` syntax errors. Corrected schema uses single-line relation attributes. Do not assume every migration or connection test passed: inspect local files, run validation and verify migration status before changing existing code. Never reset the database automatically. Do not change SeatSync or its database.

Expected local `.env` (development only):

```dotenv
PORT=3000
NODE_ENV=development
DATABASE_URL="postgresql://postgres:postgres@localhost:5542/reliable_call_events?schema=public"
WORKER_POLL_MS=1000
WEBHOOK_TIMEOUT_MS=5000
WEBHOOK_LEASE_MS=30000
WEBHOOK_MAX_ATTEMPTS=5
WEBHOOK_BASE_DELAY_MS=2000
WEBHOOK_MAX_DELAY_MS=60000
```

Worker settings are proposed demo defaults, not confirmed existing config. Validate them at startup; lease duration must comfortably exceed request timeout and processing overhead. Commit `.env.example`, never real `.env`, secrets, node_modules or coverage. Docker credentials shown are local demo values only. Use `import 'dotenv/config'` in the Prisma config if applicable and app startup. A generated `prisma.config.ts` does not require converting the application to TypeScript. Inspect existing scripts before replacing them.

## 3. Architecture

```mermaid
flowchart TD
  P[Mock telephony provider] -->|Authenticated call.completed| A[Express ingress]
  A --> V[Validate and resolve workspace]
  V --> T[Single PostgreSQL transaction]
  T --> C[Call: unique identity]
  T --> U[Workspace usage: atomic increment]
  T --> O[WebhookDelivery: persistent outbox]
  O --> W[Background worker: atomic claim and lease]
  W -->|HMAC signed POST| R[Customer mock receiver]
  W -->|Success| D[DELIVERED]
  W -->|Failure, attempts left| B[RETRYING with nextAttemptAt]
  B --> W
  W -->|Attempts exhausted| L[DEAD_LETTER]
  L -->|Authorized replay| O
  K[Customer API key] --> Q[Workspace-scoped query and replay APIs]
  Q --> C
  Q --> U
  Q --> O
```

The API must acknowledge a valid event only after the database transaction commits. Network delivery must never be performed inside that transaction. The worker claims a committed job in a short transaction, performs HTTP outside the transaction, then conditionally records the result. Separate worker and API processes are preferred for a clear demo; a single process running both is acceptable if lifecycle is documented.

## 4. Database design

Use existing migrations and schema as the source of truth for implementation. The following is the agreed baseline. Keep Prisma relations on single lines. Use PostgreSQL UUIDs for internal IDs, UTC instants for timestamps (Prisma DateTime; explicitly document storage as UTC), and integer duration in seconds. Add database constraints through a migration if useful; application validation remains mandatory.

### 4.1 Workspace

| Field | Type / constraints | Meaning |
|---|---|---|
| id | UUID PK | Tenant identity |
| name | String | Business name |
| apiKeyHash | String UNIQUE | SHA-256 of high-entropy customer key |
| providerKeyHash | String UNIQUE | SHA-256 of separate provider key |
| webhookUrl | String | Trusted configured receiver |
| webhookSecret | String | Per-workspace signing secret (demo storage only) |
| createdAt, updatedAt | DateTime | Audit timestamps |

Relations: calls 1:N, usage 1:0..1, deliveries 1:N. Never expose keys/hashes/secrets through API responses. Use seed script to create two workspaces and their usage rows.

### 4.2 Call

| Field | Type / constraints |
|---|---|
| id | UUID PK |
| workspaceId | UUID FK to Workspace |
| providerCallId | String |
| providerEventId | String |
| durationSeconds | Int, nonnegative |
| startedAt, endedAt | DateTime |
| createdAt | DateTime default now |

Constraints: `@@unique([workspaceId, providerCallId])`, `@@unique([workspaceId, providerEventId])`, `@@unique([id, workspaceId])`. Index: `@@index([workspaceId, endedAt])`. Optional one-to-one delivery. Duration and completion timestamp come from provider data, not receipt time.

### 4.3 WorkspaceUsage

| Field | Type / constraints |
|---|---|
| id | UUID PK |
| workspaceId | UUID UNIQUE FK |
| totalCalls | Int default 0 |
| totalDurationSeconds | BigInt default 0 |
| updatedAt | DateTime updated automatically |

Use atomic increment inside ingestion transaction. Serialize BigInt as a decimal string in JSON (e.g. `"120"`). No floating point billing. Usage must equal the count and sum of persisted calls for the tenant.

### 4.4 WebhookDelivery

| Field | Type / constraints |
|---|---|
| id | UUID PK |
| workspaceId | UUID FK |
| callId | UUID |
| eventId | UUID UNIQUE, stable across attempts and replays |
| payload | Json, immutable business snapshot |
| status | WebhookStatus default PENDING |
| attempts | Int default 0; attempts in current replay cycle |
| maxAttempts | Int default 5 |
| nextAttemptAt | DateTime default now |
| lastAttemptAt, deliveredAt | Nullable DateTime |
| lastError | Nullable String, sanitized and bounded |
| lockedUntil | Nullable DateTime |
| lockToken | Nullable String |
| replayCount | Int default 0 |
| createdAt, updatedAt | DateTime |

Enum: `PENDING`, `PROCESSING`, `RETRYING`, `DELIVERED`, `DEAD_LETTER`.

Relationships: Workspace FK and composite FK `(callId, workspaceId)` → Call `(id, workspaceId)` to prevent mismatched tenant/call references. Unique `(callId, workspaceId)` ensures one outgoing job per call. Indexes: `(status, nextAttemptAt)`, `(status, lockedUntil)`, `(workspaceId, status)`. A composite foreign key enforces write consistency but does not replace authorization of reads.

## 5. API contract (proposed implementation)

Base URL: `http://localhost:3000`. All customer endpoints require `X-API-Key`; ingress requires `X-Provider-Key`. These are distinct credentials. Resolve tenant on server by hashing key and querying Workspace; never trust tenant IDs provided by callers. Use `Content-Type: application/json`. Routes may be adjusted to existing code only if docs and tests are updated consistently.

| Method | Path | Auth | Success |
|---|---|---|---|
| GET | `/health` | None | 200, minimal status |
| POST | `/api/webhooks/provider` | Provider key | 201 new, 200 duplicate |
| GET | `/api/calls` | Customer key | 200 tenant list |
| GET | `/api/calls/:id` | Customer key | 200 tenant call |
| GET | `/api/usage` | Customer key | 200 tenant aggregate |
| GET | `/api/webhook-deliveries` | Customer key | 200 tenant list; optional status filter |
| GET | `/api/webhook-deliveries/dead-letter` | Customer key | 200 tenant dead-letter list |
| GET | `/api/webhook-deliveries/:id` | Customer key | 200 tenant job |
| POST | `/api/webhook-deliveries/:id/replay` | Customer key | 202 queued |

Declare static dead-letter route before parameterized ID route. List APIs use `limit` default 20, max 100, `offset` default 0, deterministic descending timestamp then ID ordering. Response example `{ "data": [], "pagination": { "limit": 20, "offset": 0 } }`. Explicitly select safe public fields. Never return raw credentials. UUID path parameters must be validated.

### 5.1 Incoming event

```http
POST /api/webhooks/provider
X-Provider-Key: <workspace-provider-key>
Content-Type: application/json
```

```json
{
  "eventId": "evt_001",
  "eventType": "call.completed",
  "callId": "call_101",
  "durationSeconds": 120,
  "startedAt": "2026-12-14T10:00:00Z",
  "endedAt": "2026-12-14T10:02:00Z"
}
```

Field naming decision: use `durationSeconds` consistently (earlier conceptual sample used `duration`). Workspace derived from authenticated provider key; do not require body workspaceId. If legacy payload includes one, reject mismatched identity rather than using it to select a tenant. Validate supported event type, nonempty bounded IDs, nonnegative integer duration within PostgreSQL Int range, valid timezone-aware timestamps and end >= start. Do not enforce duration equals elapsed wall time unless provider contract requires it; call duration may mean connected/billable time. Reject unsupported events with 400. Limit JSON request size (e.g. 64 KB).

New response (201): `{"data":{"id":"<internal-uuid>","providerCallId":"call_101"},"duplicate":false}`. Duplicate (200): same internal ID, `duplicate:true`. Identical business data with a new provider event ID but same call ID is a duplicate. Same call ID with conflicting final data or same event ID referring to a different call returns 409 and does not mutate usage. Compare normalized timestamps and duration for duplicate checks. If both unique identities resolve to different existing rows, return 409. Never treat all unique violations as successful duplicates.

### 5.2 Usage response

```json
{
  "data": {
    "workspaceId": "<workspace-uuid>",
    "totalCalls": 1,
    "totalDurationSeconds": "120"
  }
}
```

### 5.3 Error response

```json
{"error":{"code":"NOT_FOUND","message":"Resource not found"}}
```

400 invalid request, 401 missing/invalid credentials, 404 missing or cross-tenant resource, 409 conflicting event or replay of non-dead-letter state, 500 unexpected failure. Do not reveal whether another tenant's resource exists. Log internal errors without secrets or sensitive payloads; use centralized Express error middleware. Ensure async failures reach error handler for installed Express version.

## 6. Functional requirements

### FR-01 Authentication and workspace isolation (P0)

Generate high-entropy API and provider keys using `crypto.randomBytes`; SHA-256 hash for lookup. Customer credentials must not authenticate ingress, and provider credentials must not authorize customer reads. All calls, usage, deliveries, dead-letter lists and replay mutations must derive workspace ID from middleware. Filter both resource ID and workspace ID in database query/update. Use safe field selection and return 404 for foreign resources. Seed two tenants with distinct keys and secrets; expose only local demo credentials via explicit seed output or ignored config. No hard-coded real secrets.

### FR-02 Atomic ingestion and idempotency (P0)

1. Authenticate, validate and normalize event.
2. Start Prisma interactive transaction.
3. Insert Call under unique constraints (database is final authority; do not rely on check-then-insert alone).
4. Atomically increment WorkspaceUsage totalCalls by 1 and duration by event duration. Seed usage rows in advance, or safely upsert with atomic increments and handle concurrency.
5. Generate stable outgoing event ID and immutable payload; insert WebhookDelivery PENDING with attempts 0 and nextAttemptAt now.
6. Commit all three writes and return 201.
7. On unique violation (`P2002`), roll back transaction, then query by both tenant-scoped provider identifiers outside failed transaction; return 200 only for genuine matching duplicate, otherwise 409 or propagate unexpected violation. Other errors roll back and return appropriate failure. If using serializable isolation or retryable write conflicts, retry a bounded number of times.

Acceptance: concurrent identical events create one Call, one usage increment and one delivery. Crash before commit leaves none; crash after commit but before HTTP response is safe on retry. Do not catch a failed PostgreSQL statement and continue issuing SQL in the same aborted transaction.

### FR-03 Late and out-of-order processing (P0)

Process every distinct completed call independently. Do not reject older timestamps or maintain a global latest-event watermark. Store event timestamps, sort call listing by endedAt, and update aggregate regardless of receipt order. Same-call corrections are not supported in MVP: first accepted final record remains unchanged and conflict is explicit. Outbound notification order is not guaranteed; include timestamps and stable IDs for customer processing.

### FR-04 Persistent job claim and worker recovery (P0)

Poll due PENDING/RETRYING rows and expired PROCESSING leases. Claim atomically using PostgreSQL `FOR UPDATE SKIP LOCKED` in a short transaction plus update, or conditional update-and-check affected count. Use parameterized Prisma raw SQL (never concatenate untrusted data). Set status PROCESSING, random lockToken, lockedUntil, lastAttemptAt; increment attempts when beginning a new attempt. Only claim if attempts < maxAttempts. For expired leases with exhausted attempts, transition to DEAD_LETTER rather than leave stuck. Expired leases with attempts left are eligible for another attempt. Use database clock consistently for comparisons where practical.

Commit claim before HTTP request. Finalize result only when `id`, `status=PROCESSING` and `lockToken` still match; stale workers must not overwrite current claims. Clear lock fields on finalization. Limit batch/concurrency, avoid overlapping poll loops, use request timeouts, and allow graceful shutdown. Leases reduce concurrent sends but cannot guarantee exactly-once network effects; receiving side must deduplicate.

### FR-05 Signed outgoing webhooks (P0)

Example immutable payload:

```json
{
  "eventId": "<outgoing-event-uuid>",
  "eventType": "call.completed",
  "workspaceId": "<workspace-uuid>",
  "callId": "call_101",
  "durationSeconds": 120,
  "startedAt": "2026-12-14T10:00:00.000Z",
  "endedAt": "2026-12-14T10:02:00.000Z"
}
```

Serialize payload once per attempt; sign the exact bytes sent. Use HMAC SHA-256 with workspace webhookSecret and message `${timestamp}.${rawBody}`. Timestamp = Unix seconds at send time. Headers: `Content-Type: application/json`, `X-Webhook-Event-Id`, `X-Webhook-Timestamp`, `X-Webhook-Signature: sha256=<hex>`.

```js
const rawBody = JSON.stringify(payload);
const timestamp = String(Math.floor(Date.now() / 1000));
const signature = createHmac('sha256', secret)
  .update(`${timestamp}.${rawBody}`)
  .digest('hex');
```

Receiver verifies raw request bytes (not reserialized parsed JSON), timestamp freshness (demo tolerance 300 seconds), signature using constant-time comparison with equal-length buffers, and event ID against signed payload. Receiver deduplicates by event ID. Send timestamp/signature may change across attempts; event ID and business payload remain stable. Use bounded request timeout and disallow redirects. Never send signing secret in headers/body or logs.

### FR-06 Retry and backoff (P0)

Treat HTTP 2xx as delivered. For demo, retry timeout/network errors and non-2xx responses; production should differentiate retryable 429/5xx vs permanent 4xx and honor appropriate Retry-After. On failed attempt n, if attempts < maxAttempts set RETRYING, nextAttemptAt = now + min(baseDelay * 2^(n-1), maxDelay), save sanitized error. Else set DEAD_LETTER. On success set DELIVERED, deliveredAt and clear lock and lastError. Use short configurable delays for demo, longer with jitter for production.

Example: 5 total attempts including initial; base 2 sec yields waits 2, 4, 8, 16 sec before subsequent attempts (30 seconds cumulative plus network durations). Do not sleep inside request handlers or rely on in-memory timers for durable scheduling. Persist nextAttemptAt and recover after restarts.

### FR-07 Dead-letter and manual replay (P0)

List dead-letter jobs per authenticated workspace, with ID, stable event ID, attempts, lastError and timestamps. Replay only jobs in DEAD_LETTER belonging to caller. Atomically change status to PENDING, reset attempts to 0, increment replayCount, set nextAttemptAt now, clear lock fields and deliveredAt. Retain lastError until next attempt or document clearing behavior. Return 202. Concurrent replay requests must not create multiple jobs: conditional update with status and tenant predicate, only one wins; second gets 409. Foreign or nonexistent ID returns 404. Never insert a new Call or increment usage on replay. Preserve existing event ID and payload.

### FR-08 Seed and mock endpoints (P0)

Provide repeatable seed creating Workspace A and Workspace B, independent credentials and receiver destinations. Re-running seed must not reset usage or delete existing calls; use deterministic dev identifiers/upserts or explicitly document isolated fresh seed. Never print real secrets. Provide local mock customer receiver (e.g. port 4000) with configurable success (200), failure (500) and timeout simulation, raw-body HMAC verification, and event deduplication demonstration. Mock control endpoints must be dev-only, not exposed in production. Use mock provider via HTTP examples or script rather than real telephony integration.

## 7. Non-functional requirements

- Reliability: database remains source of truth; durable outbox jobs survive process restarts. No promise of guaranteed delivery to permanently unavailable endpoints.
- Security: tenant scope enforced on all reads and writes; hashed credentials, distinct provider authentication, per-tenant HMAC; no credentials in Git or logs. Preconfigured mock URLs only; production requires SSRF protection (validated HTTPS destinations, DNS/IP checks including redirects/rebinding), encrypted signing secrets, credential rotation, rate limiting and TLS.
- Performance: indexed due-job polling and tenant lookups; bounded worker concurrency and pagination. No unmeasured throughput claims. Avoid external calls in transactions.
- Maintainability: modular Express routes/controllers/services/middleware/worker; JavaScript ES modules; consistent validation/error handling. Prefer readable code over premature abstractions.
- Observability: structured logs with event/job/workspace IDs, attempt, status, latency and sanitized failure. Never log secrets or unnecessary PII. Optional counts of pending/retrying/dead-letter jobs.
- Testability: isolated test database, controllable mock receiver and clock/backoff configuration; no paid services. Do not run destructive test cleanup against development or SeatSync database.

## 8. Proposed folder structure

```text
reliable-call-events/
├── prisma/
│   ├── schema.prisma
│   ├── migrations/
│   └── seed.js
├── src/
│   ├── config/       # database.js, env.js
│   ├── controllers/  # ingress, calls, usage, deliveries
│   ├── routes/
│   ├── services/     # ingestion, usage, delivery, replay
│   ├── middlewares/  # provider/customer auth, error handling
│   ├── workers/      # polling, claim, send, finalize
│   ├── utils/        # hash, signing, backoff, error helpers
│   ├── app.js        # Express app without listen (testable)
│   └── server.js     # startup and shutdown
├── scripts/          # mock receiver / demo scripts
├── tests/
├── docker-compose.yml
├── .env.example
├── .gitignore
├── package.json
├── package-lock.json
├── README.md
└── SRS.md
```

This is a guide, not a requirement to create empty files or restructure working code. Keep existing Prisma config and migrations compatible with v6.19.3. Reuse one PrismaClient per process; close on graceful shutdown and after tests.

## 9. Implementation order and definition of done

| Phase | Work | Done when |
|---|---|---|
| 1 | Project/Docker setup | DB reachable at 5542 |
| 2 | Prisma schema/client | format, validate, migration status and connection verified |
| 3 | App, auth, seed | Two distinct tenants; credentials validated |
| 4 | Ingestion and usage | Atomic transaction; duplicate/concurrent events safe |
| 5 | Customer reads | Calls/usage/deliveries scoped to tenant |
| 6 | Worker and signing | Mock receives verified signed webhook; job persisted |
| 7 | Retry/recovery | Failed delivery retried, lease recovery and dead-letter |
| 8 | Replay | Scoped conditional replay; no double usage |
| 9 | Tests | Critical cases pass against isolated DB |
| 10 | README/demo | Fresh clone setup reproducible; known limitations disclosed |

Suggested npm scripts: `dev`, `start`, `worker`, `seed`, `mock:receiver`, `test`. Add each only when implementation exists. Windows PowerShell for Node/npm/Prisma; WSL for Docker commands. Keep dependency versions locked. Use `npx prisma validate`, `npx prisma migrate status`, `npx prisma generate`; apply new migrations with `migrate dev` locally, `migrate deploy` for reproducible fresh environments. Avoid destructive resets without explicit approval.

## 10. Acceptance tests

Use Vitest/Supertest (or existing equivalent) and real PostgreSQL for concurrency and constraints. Tests must assert state, not just status codes. Run worker separately or expose deterministic single-iteration method for tests. Use a test-only database URL and guard cleanup. Use real mock HTTP for signing/retry integration where feasible.

| ID | Scenario | Expected result |
|---|---|---|
| T01 | Valid provider event | 201; one call, usage increment, one job |
| T02 | Same event repeated | 200 duplicate; unchanged call/usage/job counts |
| T03 | Same call, different event ID, identical business data | 200 duplicate; unchanged counts |
| T04 | 10 simultaneous identical requests | One business effect, no unhandled unique errors |
| T05 | Same call, conflicting duration | 409; original usage unchanged |
| T06 | Event ID reused for another call | 409; no extra call |
| T07 | Older distinct event arrives after newer | Both recorded; sum correct; ordering by endedAt |
| T08 | Same external call ID in separate workspaces | Independent records and usage |
| T09 | Missing/invalid provider or customer key; wrong key type | 401; no unauthorized effect |
| T10 | Invalid payload, negative duration, invalid dates | 400; no database writes |
| T11 | Forced transaction failure after insert | All business writes rolled back |
| T12 | Workspace A list/usage | Only A records and usage |
| T13 | A requests B call/delivery ID | 404; no leakage |
| T14 | A lists dead letters or tries to replay B job | Only A visible; replay 404; B unchanged |
| T15 | Worker sends to healthy mock | HMAC verifies, stable ID; DELIVERED |
| T16 | Wrong signature/tampered body | Mock rejects |
| T17 | Receiver fails then recovers | RETRYING then DELIVERED; attempts/backoff recorded |
| T18 | All attempts fail | DEAD_LETTER; no further automatic claims |
| T19 | Replay after recovery | Same event ID, replayCount +1; delivered; usage unchanged |
| T20 | Two concurrent replay requests | One success; no duplicate job |
| T21 | Worker crashes/lease expires | Job recovered or dead-lettered if exhausted |
| T22 | Two workers claim same job | Only one active claim; stale token cannot finalize |
| T23 | Timeout / ambiguous remote success | Retry; receiver dedupes stable ID |

Mandatory assignment proof: T12–T14 must be included, not merely manual screenshots. Prioritize T01–T04, T07, T12–T15, T17–T19 first if time limited. Do not label unrun tests as passing.

## 11. README and 10-minute interview demo

README should contain prerequisites, architecture summary, Docker and database setup, environment variables, migration/seed/run/test commands, endpoint examples, sample credentials for local demo only, retry configuration, tradeoffs and verified limitations. Include exact scripts implemented. Document how to start mock receiver and worker and trigger failure/recovery. Ensure a fresh clone can be run without hidden dependencies.

Demo sequence:

1. (1 min) Explain provider → service → workspace receiver; relate to payment callbacks and merchant notifications.
2. (2 min) Send valid event then duplicate; show one Call, one usage increment and one outbox job.
3. (1 min) Send older distinct call; show correct usage and completion timestamps.
4. (2 min) Show signed delivery, force receiver failure, observe persisted attempts/backoff/dead-letter.
5. (1 min) Recover receiver and replay same event; usage remains unchanged.
6. (2 min) Show workspace A denied access to B and run automated isolation tests.
7. (1 min) Explain transactional outbox, exactly-once internal effect vs at-least-once delivery, tradeoffs and remaining work.

Use Fintech Payment Gateway and SeatSync as separate interview demos. Do not add either project's code or secrets into this assignment. Distinguish completed SeatSync features from planned work and do not claim production mechanisms that were not implemented.

## 12. Instructions for AI coding assistants

- Read this SRS and inspect existing repository files, package.json, Prisma schema/migrations and git status before editing. Existing working code is not automatically wrong because a proposal here differs.
- Continue from verified progress; do not regenerate project from scratch. State what is implemented, missing or inconsistent.
- Use JavaScript ES modules, Prisma 6.19.3 and PostgreSQL host port 5542. Do not introduce TypeScript, Redis, RabbitMQ, NestJS, frontend or external paid services without explicit approval.
- Implement P0 requirements in small phases. Explain each change and the important engineering tradeoff so Jignesh can defend it in an interview.
- Never weaken unique constraints, atomic transaction, tenant authorization or stable event IDs merely to make tests pass. Do not skip failure handling. Do not add unbounded retries or in-memory-only queue.
- Preserve existing user changes and do not delete data, reset database, commit secrets or push changes without authorization. Check config before running migrations; use isolated test database.
- Run relevant validation/tests if environment permits. Report actual commands/results and any blockers. If unable to execute, provide commands rather than invent results.
- Prefer minimal viable implementation over enterprise complexity. Document deviations from this SRS and ask only if a materially consequential requirement cannot be resolved from the context.
- Use concise, readable comments for why decisions were made, not comments repeating syntax. Maintain README as implementation changes.

## 13. Known tradeoffs and production improvements

- PostgreSQL polling simplifies deployment and atomic writes but requires tuning under high throughput; a dedicated broker and outbox relay can be introduced later.
- Application-level tenant predicates and composite FK satisfy demo isolation when tested; PostgreSQL RLS and restricted database roles offer stronger defense in depth.
- Lifetime usage is sufficient for this assignment, not a full billing ledger. Periodic usage, provider corrections, reconciliation and pricing require additional specifications.
- Demo secrets stored in database require encryption/secret manager in production. Provider authentication could use provider-specific signed raw-body requests and replay controls.
- Retry delays are intentionally short for demonstration. Production needs jitter, error classification, alerting, durable attempt history, retention policy and operational tooling.
- HTTP delivery cannot be made exactly-once by sender alone; stable event IDs and receiver idempotency mitigate ambiguous outcomes.
- Do not represent this SRS as evidence that any unverified code, tests, migrations or production hardening are complete.
