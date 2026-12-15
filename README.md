# Reliable Call Events

A multi-tenant backend service that accepts completed call events, records each call once per workspace, tracks usage, and delivers signed customer webhooks with retries, dead-letter handling and manual replay.

**Author:** Jignesh Vadiyatar  
**Stack:** Node.js 22, JavaScript (ES modules), Express 5, PostgreSQL 16, Prisma 6, Zod, Docker Compose, Vitest and Supertest.

**Local verification:** 30/30 automated tests passed across three suites on 15 December 2026. Successful delivery, retry exhaustion and manual replay were also demonstrated manually.

## Architecture

```mermaid
flowchart LR
    P[Call provider] --> A[Express API]
    A --> V[Provider authentication and validation]
    V --> T[Atomic database transaction]
    T --> C[(Calls)]
    T --> U[(Workspace usage)]
    T --> O[(Webhook delivery outbox)]
    O --> W[Background worker]
    W --> H[Signed customer webhook]
    W --> O
    K[Customer API] --> S[Workspace authentication]
    S --> C
    S --> U
    S --> O
```

The API and worker are separate processes sharing PostgreSQL. The provider request does not wait for customer delivery. Call insertion, usage increments and outbox creation commit together or roll back together.

## Quick start

Prerequisites: Node.js 22 (tested with 22.19), npm, Docker with Compose, and an available local port 5542.

```bash
git clone https://github.com/jigneshvadiyatar/reliable-call-events.git
cd reliable-call-events
npm ci
```

Copy the environment template:

```powershell
Copy-Item .env.example .env
```

On Linux/macOS use `cp .env.example .env` instead.

```bash
docker compose up -d
npx prisma generate
npx prisma migrate deploy
npm run seed
```

Docker starts PostgreSQL 16 on **127.0.0.1:5542** with database `reliable_call_events`. The credentials in the example are for local development only.

The seed creates ABC Hospital and XYZ Bank, with separate customer API keys, provider keys and signing secrets. Save the generated credentials securely: existing workspaces are skipped on subsequent seed runs and plaintext API keys cannot be recovered from their hashes.

Start two terminals from the project directory:

```bash
npm run dev
```

```bash
npm run worker
```

Use `npm start` instead of `npm run dev` to run without nodemon. The API listens on port 3000 by default. Check `GET http://localhost:3000/health`.

### Configure a demo webhook receiver

Seeded URLs point to local port 4000; no receiver is bundled. To demonstrate successful delivery, run your own HTTP receiver or use a fresh temporary webhook testing URL with synthetic data only. Update the workspace URL using a database client:

```sql
UPDATE "Workspace"
SET "webhookUrl" = 'https://YOUR-TEST-RECEIVER',
    "updatedAt" = NOW()
WHERE id = '11111111-1111-4111-8111-111111111111';
```

Leave the second workspace URL unreachable to demonstrate retries and dead-letter handling. Configure a working receiver before manually replaying its failed delivery.

## API reference

Base URL: `http://localhost:3000`

| Method | Endpoint | Authentication |
| --- | --- | --- |
| GET | /health | None |
| POST | /api/webhooks/provider | X-Provider-Key |
| GET | /api/calls | X-API-Key |
| GET | /api/calls/:id | X-API-Key |
| GET | /api/usage | X-API-Key |
| GET | /api/webhook-deliveries | X-API-Key |
| GET | /api/webhook-deliveries/dead-letter | X-API-Key |
| GET | /api/webhook-deliveries/:id | X-API-Key |
| POST | /api/webhook-deliveries/:id/replay | X-API-Key |

### Ingest a call

```http
POST /api/webhooks/provider
Content-Type: application/json
X-Provider-Key: <provider-key>
```

```json
{
  "eventId": "evt_demo_001",
  "eventType": "call.completed",
  "callId": "call_demo_001",
  "durationSeconds": 120,
  "startedAt": "2026-12-14T10:00:00Z",
  "endedAt": "2026-12-14T10:02:00Z"
}
```

The workspace is resolved from the provider key. An optional workspaceId must match that identity. Duration must be a non-negative integer; timestamps must be ISO datetime strings with timezone information, and endedAt cannot precede startedAt.

A new call returns **201 Created**:

```json
{
  "data": {
    "id": "<internal-call-uuid>",
    "providerCallId": "call_demo_001"
  },
  "duplicate": false
}
```

An identical duplicate returns **200 OK** with duplicate set to true and the same internal ID. Conflicting stored call/event data returns 409.

### Customer queries

Use the seeded customer key in the X-API-Key header. Call and delivery detail routes accept internal UUIDs, not provider call IDs. List endpoints support page (default 1) and limit (default 20, maximum 100). Delivery lists also support status filtering.

```http
GET /api/calls?page=1&limit=20
GET /api/usage
GET /api/webhook-deliveries?status=DELIVERED
GET /api/webhook-deliveries/dead-letter
```

Lists return data and pagination metadata (page, limit, total, totalPages). Usage includes totalCalls and totalDurationSeconds; the latter is serialized as a string to preserve BigInt precision.

### Manual replay

```http
POST /api/webhook-deliveries/<delivery-uuid>/replay
X-API-Key: <customer-key>
```

No request body is needed. A successful request returns **202 Accepted**. Only DEAD_LETTER deliveries can be replayed. Replay resets attempts and scheduling, clears previous errors and locks, and increments replayCount without creating another call, usage increment or delivery record. The outgoing event ID and payload remain unchanged.

| Status | Meaning |
| --- | --- |
| 400 | Invalid input |
| 401 | Missing or invalid credentials |
| 403 | Provider workspace mismatch |
| 404 | Missing or inaccessible resource |
| 409 | Conflicting event or invalid replay state |
| 413 | Request body exceeds limit |
| 500 | Unexpected server/database error |

## Data model and idempotency

| Model | Responsibility |
| --- | --- |
| Workspace | Tenant identity, credential hashes, webhook URL and signing secret |
| Call | Immutable completed call; unique workspace/provider call and stored event IDs |
| WorkspaceUsage | One aggregate row per workspace |
| WebhookDelivery | Durable outgoing event, payload, retry state, lease and replay count |

See [Prisma schema](prisma/schema.prisma) for relations and indexes. A composite foreign key links deliveries to calls within the same workspace.

Database uniqueness constraints, rather than an in-memory duplicate cache, prevent concurrent duplicate call insertion. Prisma P2002 conflicts are checked outside the rolled-back transaction against stored call data. Late events for distinct calls are accepted independently of arrival order. Usage increments occur only on successful new call creation.

## Webhook signing

Outgoing requests contain:

| Header | Value |
| --- | --- |
| Content-Type | application/json |
| X-Webhook-Event-Id | Stable outgoing event UUID |
| X-Webhook-Timestamp | Unix timestamp in seconds |
| X-Webhook-Signature | sha256= followed by hexadecimal HMAC |

The signature is HMAC-SHA256 using the workspace signing secret and the exact UTF-8 string `timestamp.rawRequestBody`. The outgoing JSON includes eventId, eventType, workspaceId, callId (provider ID), durationSeconds, startedAt and endedAt.

Receivers should verify the signature against the raw body using a constant-time comparison, enforce an acceptable timestamp window and deduplicate by outgoing event ID. These receiver-side controls are recommendations, not a bundled receiver implementation.

## Retry and recovery

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> PROCESSING
    PROCESSING --> DELIVERED: HTTP 2xx
    PROCESSING --> RETRYING: Temporary failure
    RETRYING --> PROCESSING: Due time reached
    PROCESSING --> DEAD_LETTER: Permanent failure or attempts exhausted
    PROCESSING --> RETRYING: Expired lease with attempts remaining
    DEAD_LETTER --> PENDING: Authorized manual replay
```

Network errors, timeouts, HTTP 408, 429 and 5xx are retryable. Other non-2xx responses are treated as permanent failures; redirects are not followed.

Default schedule: five total attempts (including the initial attempt), with delays of 2, 4, 8 and 16 seconds. Actual elapsed time includes polling and network latency. Delay is capped at 60 seconds.

Jobs are claimed using an atomic conditional update with a unique lock token and lease expiration. Expired leases are recovered, and stale worker updates cannot overwrite a newer claim. Jobs are persistent across process restarts.

**Delivery semantics:** call persistence and usage are idempotent, while outgoing delivery permits duplicate transmissions (at-least-once retry semantics with a finite attempt budget). A worker can crash after sending but before recording success. Customers should deduplicate using the stable event ID.

## Configuration

| Variable | Default/example |
| --- | --- |
| PORT | 3000 |
| DATABASE_URL | Local PostgreSQL URL in .env.example |
| WEBHOOK_MAX_ATTEMPTS | 5 |
| WEBHOOK_BASE_DELAY_MS | 2000 |
| WEBHOOK_MAX_DELAY_MS | 60000 |
| WEBHOOK_TIMEOUT_MS | 5000 |
| WEBHOOK_LEASE_MS | 30000 |
| WORKER_POLL_MS | 1000 |
| WORKER_BATCH_SIZE | 10 |

The lease must exceed the request timeout. Prisma interactive transaction options are maxWait 10 seconds and timeout 15 seconds.

## Automated testing

Tests use a separate PostgreSQL database, real Prisma operations and Supertest; outgoing HTTP is mocked. The API and worker do not need to run separately.

Create the test database while the Docker container is running:

```bash
docker compose exec postgres psql -U postgres -d postgres -c "CREATE DATABASE reliable_call_events_test;"
```

If it already exists, skip creation. In PowerShell:

```powershell
Copy-Item .env.test.example .env.test
$env:DATABASE_URL = "postgresql://postgres:postgres@localhost:5542/reliable_call_events_test?schema=public"
npx prisma migrate deploy
Remove-Item Env:DATABASE_URL
npm test
```

On Linux/macOS:

```bash
cp .env.test.example .env.test
DATABASE_URL='postgresql://postgres:postgres@localhost:5542/reliable_call_events_test?schema=public' npx prisma migrate deploy
npm test
```

Confirm migrations target the test database. Tests delete test records and refuse unexpected database host, port or database name.

| Suite | Local result |
| --- | ---: |
| Workspace isolation | 10/10 |
| Ingestion and idempotency | 10/10 |
| Webhook delivery and replay | 10/10 |
| **Total** | **30/30** |

Tests cover tenant isolation, authentication, concurrent ingestion, duplicate usage prevention, late events, signature generation, backoff, permanent and transient failures, dead-letter, replay, concurrent claims and expired leases. This is a local test result, not a code coverage or production load guarantee.

## Design decisions and limitations

- PostgreSQL doubles as a durable outbox, avoiding additional queue infrastructure for this assignment. Workers poll and process batches sequentially.
- API keys are stored as SHA-256 hashes; signing secrets are stored in the database because the sender requires them. Production should use encrypted secrets, rotation and stricter access controls.
- Tenant identity comes from authenticated credentials rather than caller-supplied workspace IDs.
- Completed calls are immutable; alternate event IDs for an already recorded call are not separately persisted in a full event ledger. Event ordering across outgoing deliveries is not guaranteed.
- Production hardening would include webhook destination allowlisting and SSRF protections, HTTPS enforcement, rate limits, retry jitter, monitoring, retention policies, load testing and stronger transaction error handling.
- The assignment uses a single database and does not implement a customer management UI or a hosted receiver.

## Project layout

```text
prisma/             Schema, migrations and seed
src/config/         Database and worker configuration
src/controllers/    HTTP request handlers
src/middlewares/    Authentication
src/routes/         API routing
src/services/       Business logic and delivery
src/utils/          Validation, crypto and retry helpers
src/workers/        Persistent job processing
src/app.js          Express application
src/server.js       API entry point
src/worker.js       Worker entry point
tests/              Integration test suites
docker-compose.yml  Local PostgreSQL
vite.config.js      Test runner configuration
```

## Suggested demo

1. Seed two workspaces and start the API and worker.
2. Submit a call, resend it and verify usage only increments once.
3. Show a signed webhook delivered to a working receiver.
4. Send a call for the unreachable workspace and observe retry/dead-letter status.
5. Restore the endpoint and replay the failed delivery; verify unchanged usage and event ID.
6. Attempt cross-workspace access and run the automated tests.

