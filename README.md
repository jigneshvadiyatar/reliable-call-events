# Reliable Call Events

**Author:** Jignesh Vadiyatar

A multi-tenant application for processing completed-call events, tracking workspace usage and delivering signed webhooks with automatic retries and manual replay.

**Stack:** Node.js, Express, PostgreSQL, Prisma, React and Vite.

## Features

- Idempotent call ingestion, including duplicate, concurrent and out-of-order events.
- Atomic call storage, usage accounting and webhook scheduling.
- Signed outgoing webhooks, persistent delivery jobs, exponential backoff and dead-letter recovery.
- Workspace-scoped API authentication, customer provisioning and key rotation.
- React dashboard for calls, usage, deliveries and workspace settings.
- Local event simulator, webhook receiver and isolation checks.

[Setup](#setup) · [Architecture](#architecture) · [API reference](#api-reference) · [Testing](#automated-testing) · [Troubleshooting](#troubleshooting)

## Setup

### Prerequisites

Node.js 22.19+ on 22.x, 24.2+ on 24.x, or 26+, npm and Docker with Compose. Chrome is required only for browser tests.

### Install dependencies

From the repository root, choose your shell. Existing environment files are preserved.

**PowerShell**

```powershell
cd backend
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm ci
cd ../frontend
npm ci
cd ..
```

**Bash (Linux/macOS)**

```bash
(
  set -e
  cd backend
  if [ ! -e .env ]; then cp -n .env.example .env; fi
  npm ci
  cd ../frontend
  npm ci
)
```

Check [backend/.env.example](backend/.env.example). For a fresh local installation, use:

```dotenv
NODE_ENV=development
DATABASE_URL="postgresql://postgres:postgres@localhost:5542/reliable_call_events?schema=public"
```

### Start PostgreSQL and apply migrations

From the repository root, use a Docker-capable terminal (WSL if required).

```sh
cd backend
docker compose -p reliable-call-events up -d
docker exec reliable-call-events-db pg_isready -U postgres -d reliable_call_events
```

Once PostgreSQL accepts connections:

```sh
npx prisma migrate deploy
npx prisma generate
cd ..
```

For an existing installation, stop the application before applying migrations. Preserve the existing database, environment files and credentials. Use `docker start reliable-call-events-db` if the existing container is stopped. Do not reset or reseed the database. The provider-event migration backfills the original event IDs from existing calls.

### Workspace provisioning

To enable workspace creation, set an independent random `LOCAL_OPERATOR_KEY` in the ignored `backend/.env` (32–128 printable ASCII characters without spaces). Use a password manager or generate a 64-character hexadecimal key privately with this cross-platform command:

```sh
node -e "require('node:fs').writeFileSync(require('node:path').join(require('node:os').homedir(), '.rce-operator-key'), require('node:crypto').randomBytes(32).toString('hex'), {flag:'wx', mode:0o600})"
```

Transfer the value privately from `.rce-operator-key` to your password manager and environment file, then delete the temporary file. Never commit credentials. Existing customers can connect without an operator key.

### Run the application

From the repository root:

```sh
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). Connect using an existing customer API key, or select **Create Workspace** with the configured operator key. Save newly generated credentials securely; the creation response is shown only once.

| Component | Address |
| --- | --- |
| React portal | http://127.0.0.1:5173 |
| Express API | http://127.0.0.1:3000 |
| Local webhook receiver | http://127.0.0.1:4000 |
| PostgreSQL development database | localhost:5542/reliable_call_events |
| PostgreSQL test database | localhost:5542/reliable_call_events_test |

The launcher starts the API, worker, receiver and frontend together. PostgreSQL must already be running. It does not apply migrations, seed workspaces or change destinations. Use Ctrl+C for graceful shutdown.

### Optional seed data

For a fresh database only, supply four distinct high-entropy credentials through the private backend environment:

| Workspace | Customer key | Provider key |
| --- | --- | --- |
| ABC Hospital | HOSPITAL_CUSTOMER_KEY | HOSPITAL_PROVIDER_KEY |
| XYZ Bank | BANK_CUSTOMER_KEY | BANK_PROVIDER_KEY |

Run `npm --prefix backend run seed` from the repository root before starting the stack. Existing workspaces and their credentials remain unchanged.

### Separate processes

The root launcher is sufficient for normal use. To run services separately, stop it and use individual terminals:

| Command | Service |
| --- | --- |
| `npm --prefix backend run dev` | Express |
| `npm --prefix backend run worker` | Background worker |
| `npm --prefix backend run mock:receiver` | Local receiver |
| `npm --prefix frontend run dev` | Vite |

For separate processes, set the same independent `LOCAL_DEVELOPER_PASSWORD` in `backend/.env` (20–128 printable ASCII characters without spaces). The root launcher generates its private proxy credential automatically.

## Architecture

```mermaid
flowchart LR
    UI[React portal] -->|Customer key| API[Express]
    UI -->|Customer key via local Vite proxy| D[Protected Express routes]
    D -->|Provider key| API
    API --> TX[Atomic transaction]
    TX --> C[Call]
    TX --> U[Workspace usage]
    TX --> E[Provider event IDs]
    TX --> O[PostgreSQL outbox]
    O --> W[Existing worker]
    W -->|Signed HTTP POST| R[Local receiver]
    W --> O
    D -->|Protected controls and probes| R
```

A new call, its provider event identity, its usage increment and its pending delivery commit together before the API returns 201. The worker sends HTTP outside that transaction. A duplicate returns the original call without another usage increment or delivery.

## Data model and idempotency

| Model | Responsibility |
| --- | --- |
| Workspace | Tenant identity, credential hashes, webhook URL and signing secret |
| Call | Immutable completed call; unique workspace/provider call and stored event IDs |
| ProcessedProviderEvent | Original and alternate event IDs, unique per workspace and linked to the call by a composite foreign key |
| WorkspaceUsage | One aggregate row per workspace |
| WebhookDelivery | Durable outgoing event, payload, retry state, lease and replay count |

See [Prisma schema](backend/prisma/schema.prisma) for relations and indexes. A composite foreign key links deliveries to calls within the same workspace.

PostgreSQL uniqueness constraints arbitrate concurrent inserts. The transaction skips duplicate inserts and verifies the stored call data and event ownership before committing. Conflicts roll back the entire operation. Late events for distinct calls are accepted independently of arrival order. Usage increments occur only on successful new call creation.

## Authentication and workspace management

Customer requests use `X-API-Key`; incoming provider requests use `X-Provider-Key`. Both keys are stored as SHA-256 hashes. The authenticated key determines the workspace. Customer queries and replay are scoped to that workspace.

Workspace creation requires the local operator key. The server generates independent customer and provider keys, a signing secret and a fixed local receiver URL. Workspace and initial usage are created atomically. Credential changes serialize cross-column uniqueness checks using a transaction lock.

Workspace Settings supports customer and provider key rotation. Old keys are invalidated without changing existing calls, usage or deliveries. Lost customer keys can be recovered through the operator-authorized rotation endpoint. Existing keys cannot be retrieved. Sessions and manually entered provider keys remain in tab memory and are cleared on reload or disconnect.

### Local API contract

Use the local Vite origin for workspace POST requests. The backend requires the exact origin and host, a loopback connection and the indicated credentials. Workspace responses use `Cache-Control: no-store`. The production server exposes only the authenticated metadata read.

| Method and path | Authorization and result |
| --- | --- |
| POST `/api/workspaces/preview` | Local origin. Returns a generated UUID, proof and fixed URL. Creates no records. |
| POST `/api/workspaces` | `X-Operator-Key` with JSON `{name, preview?: {id, proof}}`. HTTP 201 returns `data` with id, name, webhookUrl, customerKey, providerKey and webhookSecret. Custom destinations are rejected. |
| GET `/api/workspaces/:id` | Owner’s `X-API-Key`. Returns id, name, approved webhookUrl or null, and providerReady. |
| POST `/api/workspaces/:id/rotate-customer-key` | Owner’s current `X-API-Key` or separate operator recovery. Returns id and customerKey under data. |
| POST `/api/workspaces/:id/rotate-provider-key` | Owner’s current `X-API-Key`. Returns id and providerKey under data. |

## API reference

Base URL: `http://127.0.0.1:3000`

| Method | Endpoint | Authentication |
| --- | --- | --- |
| GET | /health | None |
| POST | /api/webhooks/provider | X-Provider-Key |
| GET | /api/calls | X-API-Key |
| GET | /api/calls/:id | X-API-Key |
| GET | /api/usage | X-API-Key |
| GET | /api/dashboard/stats | X-API-Key |
| GET | /api/webhook-deliveries | X-API-Key |
| GET | /api/webhook-deliveries/dead-letter | X-API-Key |
| GET | /api/webhook-deliveries/:id | X-API-Key |
| POST | /api/webhook-deliveries/:id/replay | X-API-Key |

See the [workspace API contract](#local-api-contract) for provisioning, metadata and rotation.

### Ingest a call

```http
POST /api/webhooks/provider
Content-Type: application/json
X-Provider-Key: <provider-key>
```

```json
{
  "eventId": "evt_001",
  "eventType": "call.completed",
  "callId": "call_001",
  "durationSeconds": 120,
  "startedAt": "2026-12-14T10:00:00Z",
  "endedAt": "2026-12-14T10:02:00Z"
}
```

The provider key determines the workspace. An optional `workspaceId` must match it. IDs must contain 1–255 characters after trimming. Duration must be an integer from 0 to 2,147,483,647 seconds. Both timestamps require a timezone, and the call must end at or after its start. The JSON body limit is 64 KB.

A new call returns **201 Created**:

```json
{
  "data": {
    "id": "<internal-call-uuid>",
    "providerCallId": "call_001"
  },
  "duplicate": false
}
```

An identical duplicate returns **200 OK** with `duplicate: true` and the same internal ID. The same completed call with a fresh event ID also counts as a duplicate when the timestamps and duration match. The API records the alternate ID against that call. Conflicting call data or reuse of a stored event ID for a different call returns **409 Conflict**. Distinct late calls retain their original times.

### Customer queries

Use the current customer key in the X-API-Key header. Call and delivery detail routes accept internal UUIDs, not provider call IDs. List endpoints support page (default 1) and limit (default 20, maximum 100). Delivery lists also support status and internal callId UUID filtering. GET /api/dashboard/stats returns lifetime usage and status counts plus seven UTC days of calls and seconds by endedAt.

```http
GET /api/calls?page=1&limit=20
GET /api/usage
GET /api/dashboard/stats
GET /api/webhook-deliveries?status=DELIVERED
GET /api/webhook-deliveries?callId=<internal-call-uuid>
GET /api/webhook-deliveries/dead-letter
```

Lists return data and pagination metadata (page, limit, total, totalPages). Usage includes totalCalls and totalDurationSeconds; the latter is serialized as a string to preserve BigInt precision.

### Manual replay

Open **Dead Letter Queue** or **Webhook Deliveries**, select a failed delivery and choose **Replay**. Only the owning workspace can schedule replay. Developer access is unnecessary. The button shows **Scheduling...** during the request and stays locked until the next successful delivery read. See [manual replay](MANUAL-REPLAY.md) for error handling and cancellation.

```http
POST /api/webhook-deliveries/<delivery-uuid>/replay
X-API-Key: <customer-key>
```

Send no request body. **202 Accepted** means the API queued the delivery. Check the persisted status for the eventual outcome. Only DEAD_LETTER deliveries can be replayed. Replay resets attempts and scheduling, clears previous errors and locks, and increments replayCount without creating another call, usage increment or delivery record. The outgoing event ID and payload remain unchanged.

### API errors

| Status | Meaning |
| --- | --- |
| 400 | Invalid input |
| 401 | Missing or invalid credentials |
| 403 | Provider workspace mismatch |
| 404 | Missing or inaccessible resource |
| 409 | Conflicting event or invalid replay state |
| 413 | Request body exceeds limit |
| 500 | Unexpected server/database error |

## Webhook signing

Outgoing requests contain:

| Header | Value |
| --- | --- |
| Content-Type | application/json |
| X-Webhook-Event-Id | Stable outgoing event UUID |
| X-Webhook-Timestamp | Unix timestamp in seconds |
| X-Webhook-Signature | sha256= followed by hexadecimal HMAC |

The signature is HMAC-SHA256 using the workspace signing secret and the exact UTF-8 string `timestamp.rawRequestBody`. The outgoing JSON includes eventId, eventType, workspaceId, callId (provider ID), durationSeconds, startedAt and endedAt.

The local receiver checks HMAC over raw bytes using a constant-time comparison, enforces a 300-second freshness window, checks the signed workspace and event ID, and deduplicates accepted events.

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

Each polling cycle takes at most WORKER_BATCH_SIZE candidates. Up to WORKER_CONCURRENCY jobs run at once per worker. Each slot claims its next job just before sending. The next poll waits for the batch to finish, and shutdown waits for the active batch. Delivery order is unspecified.

Jobs are claimed using an atomic conditional update with a unique lock token and lease expiration. Expired leases are recovered, and stale worker updates cannot overwrite a newer claim. Jobs are persistent across process restarts.

The local worker checks the configured workspace and exact loopback URL during selection, claim and before sending. On Unix, worker startup serializes stale socket recovery using a PostgreSQL advisory transaction lock; Windows uses named pipes. A mismatch before dispatch releases the claim and restores the previous attempt count. Expired leases recover by workspace even while the URL is incompatible. A crash leaves the transmission outcome uncertain, so recovery retains the counted attempt. Eligible jobs resume after the approved URL returns. Production workers use the configured customer destinations without the local filter.

**Delivery semantics:** call persistence and usage are idempotent, while outgoing delivery permits duplicate transmissions (at-least-once retry semantics with a finite attempt budget). A worker can crash after sending but before recording success. Customers should deduplicate using the stable event ID.

## Local receiver configuration

New workspaces use `http://127.0.0.1:4000/webhooks/<workspace-uuid>`. Seeded workspaces use the following mappings:

| Workspace | Default ID | Receiver URL |
| --- | --- | --- |
| ABC Hospital | `11111111-1111-4111-8111-111111111111` | `http://127.0.0.1:4000/webhooks/hospital` |
| XYZ Bank | `22222222-2222-4222-8222-222222222222` | `http://127.0.0.1:4000/webhooks/bank` |

The worker pauses local deliveries to mismatched destinations. Existing URLs are never changed automatically. Seed IDs can be overridden using `HOSPITAL_WORKSPACE_ID` and `BANK_WORKSPACE_ID`. The corresponding provider key environment variables are optional fallbacks; a current provider key entered in the simulator takes priority.

Local controls require the exact Vite origin, loopback access, customer authentication and the private proxy credential. The mock receiver supports success, failure and timeout modes; signature probes do not affect usage. Accepted simulator calls persist in the development database. Receiver receipts and deduplication state are held in memory and clear on restart.

### Inspect and prepare local destinations

Stop existing workers first. In a Docker-capable terminal run:

```powershell
docker exec -it reliable-call-events-db psql -U postgres -d reliable_call_events
```

In psql, check the database name, identities, whether URLs match, and pending work. This query checks the default seed IDs and dynamic UUID paths without revealing private URLs. If seed IDs were overridden, adapt the CASE expression to your verified mappings.

```sql
SELECT current_database();
SELECT w.id, w.name,
  w."webhookUrl" = ('http://127.0.0.1:4000/webhooks/' ||
    CASE w.id
      WHEN '11111111-1111-4111-8111-111111111111' THEN 'hospital'
      WHEN '22222222-2222-4222-8222-222222222222' THEN 'bank'
      ELSE w.id::text
    END) AS local_destination,
  count(d.id) FILTER (WHERE d.status IN ('PENDING','PROCESSING','RETRYING')) AS outstanding
FROM "Workspace" w LEFT JOIN "WebhookDelivery" d ON d."workspaceId" = w.id
GROUP BY w.id;
```

Only if you intend to redirect the two named synthetic workspaces, save their previous destinations privately, review outstanding jobs, then run this explicit update. **Existing pending and retrying jobs will also use the new destination.** Adjust IDs and names to match your verified identities. No launcher or test performs this change in development.

```sql
BEGIN;
UPDATE "Workspace" SET "webhookUrl" = 'http://127.0.0.1:4000/webhooks/hospital', "updatedAt" = NOW()
WHERE current_database() = 'reliable_call_events'
  AND id = '11111111-1111-4111-8111-111111111111' AND name = 'ABC Hospital'
RETURNING id, name;
UPDATE "Workspace" SET "webhookUrl" = 'http://127.0.0.1:4000/webhooks/bank', "updatedAt" = NOW()
WHERE current_database() = 'reliable_call_events'
  AND id = '22222222-2222-4222-8222-222222222222' AND name = 'XYZ Bank'
RETURNING id, name;
```

Check both returned names. Enter `COMMIT;` only for the intended rows, otherwise `ROLLBACK;`. Exit with `\q` and start the stack. The local worker limits claims and sends to the exact approved destinations. The simulator rejects mismatches. Expired leases for configured workspaces can still be recovered while dispatch is paused. Receiver defaults are hospital success and bank failure.

## Configuration

The [local configuration](backend/src/config/local.js) sets the development ports. The [worker configuration](backend/src/config/worker.js) reads the following settings from the backend environment.

| Variable | Default/example |
| --- | --- |
| WEBHOOK_MAX_ATTEMPTS | 5 |
| WEBHOOK_BASE_DELAY_MS | 2000 |
| WEBHOOK_MAX_DELAY_MS | 60000 |
| WEBHOOK_TIMEOUT_MS | 5000 |
| WEBHOOK_LEASE_MS | 30000 |
| WORKER_POLL_MS | 1000 |
| WORKER_BATCH_SIZE | 10 |
| WORKER_CONCURRENCY | 3 |

Worker settings must be positive safe integers. The lease must exceed the request timeout. Prisma interactive transaction options are maxWait 10 seconds and timeout 15 seconds.

## Automated testing

The backend and browser suites use `reliable_call_events_test` on port 5542. **Run them sequentially.** Backend tests clear test records. The Chrome fixture checks the configured URL and actual database name, creates synthetic workspaces and starts the same stack on temporary loopback ports. It does not need development keys.

### Prepare the test database once

Skip creation if the test database already exists. With the project container running, use a Docker-capable terminal.

```powershell
docker exec reliable-call-events-db psql -U postgres -d postgres -c "CREATE DATABASE reliable_call_events_test;"
```

From the repository root, prepare `backend/.env.test` from the [test environment template](backend/.env.test.example) and deploy migrations only to the test database. The following PowerShell example uses the bundled PostgreSQL credentials. If yours differ, adjust the connection settings privately before running the migration.

```powershell
cd backend
if (!(Test-Path .env.test)) { Copy-Item .env.test.example .env.test }
$previousUrl = $env:DATABASE_URL
try {
    $env:DATABASE_URL = "postgresql://postgres:postgres@localhost:5542/reliable_call_events_test?schema=public"
    npx prisma migrate deploy
} finally {
    $env:DATABASE_URL = $previousUrl
    cd ..
}
```

Bash equivalent from the repository root with the bundled test credentials. The database override applies only to the migration command.

```bash
(
  set -e
  cd backend
  if [ ! -e .env.test ]; then cp -n .env.test.example .env.test; fi
  DATABASE_URL='postgresql://postgres:postgres@localhost:5542/reliable_call_events_test?schema=public' npx prisma migrate deploy
)
```

### Run checks

From the repository root, run the commands in order.

```powershell
npm --prefix backend test
npm --prefix frontend test
npm --prefix frontend run lint
npm --prefix frontend run build
npm --prefix frontend run test:browser
git diff --check
```

The [verification record](frontend/verification.html) dated **16 December 2026** reports eight backend suites (75 passed on Linux, 72 passed and three Unix-only cases skipped on Windows), ten frontend tests, a passing Chrome workflow, ESLint and a production build. This is a saved result. Use the commands above to verify a new checkout.

| Suite | Coverage |
| --- | --- |
| `isolation.test.js` | Workspace boundaries, dashboard totals and call-specific delivery lookup |
| `workspace.test.js` and `workspaces.mjs` | Creation, authorization, rollback, rotation, dynamic signed delivery, replay and reconnect after stack restart |
| `seed.test.js` | Cross-workspace key separation, validation and concurrent provisioning |
| `ingestion.test.js` | Alternate IDs, backfill, idempotency, concurrency, rollback, validation, late and conflicting calls |
| `worker-lock.test.js` | Active worker rejection, concurrent startup, clean shutdown and safe Unix socket recovery |
| `webhook.test.js` | Signing, retry policy, leases, destination recovery, bounded concurrency, shutdown and replay |
| `receiver.test.js` | Real loopback delivery, signature rejection, timeout, recovery and deduplication |
| `developer.test.js` | Developer authorization, input restrictions and destination checks |
| `events.test.js` and `browser.mjs` | Simulator scenarios, customer replay, retry exhaustion and recovery, developer workflows, delayed responses, isolation and mobile navigation |

The customer build is written to `frontend/dist`. Hosting it requires SPA fallback routing and same-origin access to `/api` and `/health`.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Port occupied or duplicate worker | Stop your previous stack or individual processes in their original terminals. The launcher does not kill other processes. |
| API cannot start | Check PostgreSQL, `backend/.env`, `NODE_ENV=development`, the database name and port. |
| Prisma P2021 / missing table | Stop the application, confirm the development database and run `npx prisma migrate deploy` and `npx prisma generate` in `backend/`. |
| Customer connection returns 401 | Use the current customer key for that workspace. Customer, provider and operator keys serve different purposes. |
| No receiver mapping | Check that the stored destination matches its approved UUID path or configured seed mapping. Newly provisioned workspaces require no restart. |
| Simulator returns 409 | A local destination mismatch blocks submission. A provider conflict means a stored call or event disagrees with the payload. Inspect the message and submitted IDs. |
| Local controls return 503 | Use the root launcher or configure the separate-process proxy credential. If the provider key is missing or invalid, enter the current key or rotate it in Workspace Settings. |
| A call is stored but delivery stays pending | Check that the worker and receiver are running and the workspace URL exactly matches its local receiver path. The API health check only covers Express. |

## Repository layout

| Path | Responsibility |
| --- | --- |
| [dev.mjs](dev.mjs) | Startup checks, shared service lifecycle and shutdown |
| [backend/src](backend/src) | API routes, authentication, ingestion, delivery, usage and PostgreSQL worker |
| [backend/prisma](backend/prisma) | Schema, migrations and seed script |
| [backend/scripts](backend/scripts) | Local webhook receiver and controls |
| [backend/tests](backend/tests) | Vitest integration tests and guarded browser fixture |
| [frontend/src](frontend/src) | React routes, session state, API clients, components and polling hooks |
| [frontend/tests](frontend/tests) | Node unit tests and Playwright browser checks |

See the [frontend source map](frontend/README.md) for individual pages and components.
