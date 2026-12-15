# Reliable Call Events

**Author:** Jignesh Vadiyatar · **Stack:** Node.js, Express, Prisma, PostgreSQL, React and Vite

A multi-tenant service that receives completed-call events, records each distinct call once, increments workspace usage once and schedules a signed customer webhook in the same database transaction. A persistent PostgreSQL worker retries temporary failures with exponential backoff and supports dead-letter inspection and manual replay.

**Guarantees:** idempotent call storage and usage accounting; outgoing webhooks may be transmitted more than once and have a finite retry budget. This is a local implementation with real HTTP delivery to a signed mock customer receiver, not a production-hosted service.

[Quick start](#quick-start) · [Assignment coverage](#assignment-coverage) · [Architecture](#architecture) · [Live walkthrough](#founder-walkthrough) · [API reference](#api-reference) · [Tests](#automated-testing) · [Detailed setup](#start-here) · [Limitations](#delivery-guarantees-and-limitations)

## Assignment coverage

| Requirement | Implementation / evidence |
| --- | --- |
| Receive completed-call webhooks | `POST /api/webhooks/provider`; provider key identifies the workspace |
| Deduplicate events and calls, including concurrent submissions | PostgreSQL unique constraints and transactional conflict handling |
| Accept late and out-of-order calls | Immutable completed calls retain their original timestamps |
| Account for usage per workspace | Atomic usage increment only for a newly inserted call |
| Send signed customer webhooks | HMAC-SHA256 over timestamp and raw JSON; stable event ID |
| Retry with backoff | Persistent outbox, atomic claims, leases and bounded concurrency |
| Dead-letter list and manual replay | Customer-scoped APIs and UI; replay preserves event ID and usage |
| Prove workspace isolation | [Isolation integration tests](backend/tests/isolation.test.js) and browser verification |

Additional features: eight-page React interface, workspace creation, API key rotation, dynamic local receivers, event simulator, signature probes and isolation test UI.

## Quick start

**Fresh checkout only.** Use Node.js 22.19+ on 22.x, 24.2+ on 24.x, or 26+, npm and Docker with Compose. Run from the repository root using PowerShell; use the Docker-capable terminal for the Docker commands. For an existing database, follow [Start here](#start-here) instead. Never reset an existing database or overwrite its environment file.

```powershell
cd backend
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm ci
docker compose -p reliable-call-events up -d
docker exec reliable-call-events-db pg_isready -U postgres -d reliable_call_events
# Wait until PostgreSQL reports that it is accepting connections.
npx prisma migrate deploy
npx prisma generate
cd ../frontend
npm ci
cd ..
```

Generate a separate high-entropy operator key (e.g. 64 random hexadecimal characters in a password manager) and set `LOCAL_OPERATOR_KEY` in the ignored `backend/.env`. Keep the default local database URL and `NODE_ENV=development` for a fresh installation. Do not commit or log secrets.

```powershell
npm run dev
```

Open **[http://127.0.0.1:5173](http://127.0.0.1:5173)**, choose **Create Workspace**, enter a name and the operator key, save the generated credentials privately, then select **Connect Workspace**. Repeat for a second workspace to test isolation. This path does not require seeding. Alternatively, use the [seed instructions](#fresh-database-only) to create ABC Hospital and XYZ Bank with predetermined receiver paths.

The launcher starts Express (3000), Vite (5173), the worker and mock receiver (4000). PostgreSQL must already be running on port 5542. Use Ctrl+C to stop the stack.

## How it works

```mermaid
flowchart LR
    P[Provider] --> A[Express ingestion]
    A --> T[One PostgreSQL transaction]
    T --> C[Call and event ledger]
    T --> U[Workspace usage]
    T --> O[Pending outbox]
    O --> W[Webhook worker]
    W -->|Signed HTTP POST| R[Customer receiver]
    W -->|Persist outcome| O
```

1. The provider key identifies the workspace. PostgreSQL uniqueness constraints arbitrate duplicate inserts, including concurrent copies.
2. The call, provider-event ledger, usage and delivery row commit atomically. Identical duplicates return 200 without another usage increment; conflicting data returns 409.
3. The worker claims a due delivery with a lease and lock token, signs its JSON payload and sends it outside the transaction.
4. Temporary failures retry with default delays of 2, 4, 8 and 16 seconds (five attempts total). Permanent failures and exhausted retries enter the dead-letter queue.
5. Manual replay schedules the same delivery and preserves its event ID, payload and usage. Customers should deduplicate on the stable event ID.
6. Customer queries and replay are scoped to the authenticated workspace; composite foreign keys enforce tenant-consistent relationships.

### Core files for review

| File | Responsibility |
| --- | --- |
| [call.service.js](backend/src/services/call.service.js) | Ingestion transaction, event idempotency and usage |
| [schema.prisma](backend/prisma/schema.prisma) | Models, uniqueness and composite foreign keys |
| [webhook.worker.js](backend/src/workers/webhook.worker.js) | Claims, leases, retries and recovery |
| [webhook.service.js](backend/src/services/webhook.service.js) | Signed outbound HTTP requests and failure classification |
| [isolation.test.js](backend/tests/isolation.test.js) | Cross-workspace access proof |
| [workspace.test.js](backend/tests/workspace.test.js) | Additional provisioning and rotation tests |

## Reviewer walkthrough

Connect two workspaces, then use the following short workflow:

1. **Calls → Add Call:** send a 120-second event; verify HTTP 201, one new call, +120 seconds and one delivery.
2. Resend the duplicate (200); send five concurrent copies of a fresh event (one 201, four 200); send a conflict (409). Verify usage does not double-count. Send a distinct late event.
3. **Webhook Receiver:** inspect a verified signed receipt. Select Failure, send a new call and observe retries until DEAD_LETTER.
4. Restore Success, open the dead letter and select Replay. Verify DELIVERED with the same event ID and unchanged usage.
5. **Isolation Test:** verify owner HTTP 200 and other workspace HTTP 404.

See the [full ten-minute walkthrough](#founder-walkthrough) for signature probes, timeouts and additional checks. See [workspace creation and credentials](#workspace-creation-and-credentials) for onboarding and key rotation.

## Test evidence

The [recorded verification report](frontend/verification.html) dated 16 December 2026 reports **68 backend tests across seven suites and 10 frontend tests passing**, plus Chrome end-to-end, ESLint and production build checks. The backend count corresponds to 66 test declarations, one of which expands to three cases. These are recorded results, not a new execution.

Prepare the isolated test database using [Automated testing](#automated-testing), then run the checks in order:

```powershell
npm --prefix backend test
npm --prefix frontend test
npm --prefix frontend run lint
npm --prefix frontend run build
npm --prefix frontend run test:browser
git diff --check
```

## Design choices at a glance

- **PostgreSQL outbox rather than a separate broker:** keeps ingestion and delivery scheduling atomic without additional infrastructure. It does not guarantee eventual external delivery.
- **Immutable completed calls:** late or out-of-order distinct calls are accepted; changed data for an existing call is rejected with 409.
- **Local destinations:** the receiver performs real signed HTTP verification; local destinations are restricted to approved loopback receiver URLs.
- **Application-scoped isolation:** authenticated workspace filters and composite foreign keys, backed by integration tests.

---

## Detailed reference

The remaining sections preserve installation, upgrade, credential, API, worker and troubleshooting details. They are not required reading for the initial review.

## Start here

For an **existing installation**, stop any running API, worker and launcher before upgrading. Start PostgreSQL and confirm that `DATABASE_URL` points to your existing development database. From the repository root, apply pending migrations and regenerate Prisma Client once before starting the updated code.

```powershell
cd backend
npx prisma migrate deploy
npx prisma generate
cd ..
```

The [provider event migration](backend/prisma/migrations/20261215000100_provider_events/migration.sql) adds one table and copies each existing call’s original provider event ID and creation time. Previously unrecorded alternate IDs cannot be recovered. Keep old API processes stopped during migration so they cannot accept untracked events. No reset or reseed is required.

For subsequent starts, run the following from the repository root.

```powershell
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173) and enter an existing **customer API key**. Use this exact origin for local requests. Press Ctrl+C in the launcher terminal to stop the stack.

| Component | Local address or database |
| --- | --- |
| React + Vite | `http://127.0.0.1:5173` |
| Express API | [Health check](http://127.0.0.1:3000/health) on port 3000 |
| Signed webhook receiver | `http://127.0.0.1:4000` |
| Development PostgreSQL | `localhost:5542/reliable_call_events` |
| Automated tests only | `localhost:5542/reliable_call_events_test` |

The [launcher](dev.mjs) starts the API, receiver, Vite and existing worker in one Node process. It checks the local database configuration and ports. PostgreSQL must already be running. Startup does not create databases, apply migrations, seed workspaces or change destinations.

### Install dependencies

Use Node.js 22.19+ on the 22.x line, 24.2+ on 24.x, or 26+, npm and PostgreSQL 16. Run Docker commands in the terminal or WSL distribution that owns your container. Google Chrome is needed only for browser tests.

From the repository root, install the backend and frontend packages separately. The root package only defines the launcher. Choose one shell.

**PowerShell**

```powershell
cd backend
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm ci
npx prisma generate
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
  npx prisma generate
  cd ../frontend
  npm ci
)
```

Both options preserve existing environment files. The Docker, migration and launch commands below also work in Bash.

Check [backend/.env.example](backend/.env.example) against the ignored `backend/.env`. The launcher requires `NODE_ENV=development`. The bundled Compose configuration uses the following development URL.

```dotenv
DATABASE_URL="postgresql://postgres:postgres@localhost:5542/reliable_call_events?schema=public"
```

**Existing database.** Keep your current credentials and data. If the container is stopped, run `docker start reliable-call-events-db`. Return to [Start here](#start-here). Reseeding skips existing workspaces and cannot recover a lost key.

### Fresh database only

Skip this section if your workspaces already exist. From the repository root, start the supplied [PostgreSQL container](backend/docker-compose.yml), wait for PostgreSQL to accept connections, then deploy the existing migrations.

```powershell
cd backend
docker compose -p reliable-call-events up -d
docker exec reliable-call-events-db pg_isready -U postgres -d reliable_call_events
npx prisma migrate deploy
```

Before seeding, generate and save four distinct high-entropy keys privately. Supply these variables to the seed process through its environment or the ignored `backend/.env`.

| Workspace | Customer key for browser login | Provider key for ingestion |
| --- | --- | --- |
| ABC Hospital | `HOSPITAL_CUSTOMER_KEY` | `HOSPITAL_PROVIDER_KEY` |
| XYZ Bank | `BANK_CUSTOMER_KEY` | `BANK_PROVIDER_KEY` |

Run these commands while still in `backend/`.

```powershell
npm run seed
cd ..
npm run dev
```

The [seed script](backend/prisma/seed.js) creates each missing workspace with zero usage, a server-generated signing secret and its local receiver URL. It checks all required keys together against both stored key types and the configured developer and operator credentials. A single transaction provisions missing workspaces and usage rows. Existing credentials remain unchanged. Output names created workspaces without exposing secrets. Keep the original keys in a password manager. Customer keys can be removed from the seed environment afterward. Keep provider keys server-side for simulation.

### Individual commands

If you prefer separate processes, stop the root launcher first. Run each command in its own terminal from the repository root.

| Command | Service |
| --- | --- |
| `npm --prefix backend run dev` | Express with nodemon |
| `npm --prefix backend run mock:receiver` | Local signed webhook receiver |
| `npm --prefix backend run worker` | PostgreSQL worker |
| `npm --prefix frontend run dev` | Vite portal |

## Workspace access

Connect with a customer key and an optional display label. The API validates the key through `GET /api/usage` and supplies the workspace UUID. Use **Add workspace** to connect another customer, then switch from the header. Switching clears the current view and cancels pending reads. Reloading clears the in-memory sessions.

| Page | What you can inspect |
| --- | --- |
| Overview | Lifetime usage, delivery counts and success rate, seven UTC days of calls and duration, and recent records |
| Calls | Completed calls ordered by end time, current-page search, identifiers and the related webhook |
| Event Simulator | Submit synthetic events to the active workspace |
| Webhook Deliveries | Server-side status filters, attempts, retry countdown, latest error and stored payload |
| Webhook Receiver | Change local receiver modes and inspect signed receipts |
| Dead Letter Queue | Failed deliveries eligible for manual replay |
| Isolation Test | Compare owner and cross-workspace access |
| Workspace Settings | Name, ID, destination, connection, local label, credentials, rotation and disconnect |

## Workspace creation and credentials

### One-time local setup

Start with the existing migrated database. This feature uses the existing Workspace and WorkspaceUsage tables. No additional migration, reseed or database is required.

1. Generate an independent high-entropy key in a password manager (for example, 64 random hexadecimal characters). Set `LOCAL_OPERATOR_KEY` in the ignored `backend/.env` to this value. Use 32–128 printable ASCII characters without spaces. Keep it separate from customer, provider and proxy credentials. Never put it in a `VITE_*` variable.
2. Restart the stack from the repository root with `npm run dev` and open http://127.0.0.1:5173. The launcher handles the proxy credential automatically. No further environment edits or restarts are needed for additional workspaces.
3. Leave the operator key unset to disable provisioning and operator recovery. Existing customer connections continue to work.

To generate a new operator key locally in PowerShell or Bash, run this once. It writes 32 random bytes as hex to a new file in your home directory, refuses to replace an existing file and prints no key.

```sh
node -e "require('node:fs').writeFileSync(require('node:path').join(require('node:os').homedir(), '.rce-operator-key'), require('node:crypto').randomBytes(32).toString('hex'), {flag:'wx', mode:0o600})"
```

Transfer the value privately from `.rce-operator-key` to your password manager and the unset `LOCAL_OPERATOR_KEY` in `backend/.env`, then delete the temporary file and restart the stack.

### Create and exercise a workspace

1. Choose **Create Workspace** on the connection screen or use **Add workspace** in the header. Enter a name and the operator key. The server generates a signed preview of the unique read-only receiver URL. Submit once.
2. **Save the credentials securely.** Copy individual values or use **Copy All Credentials** and save them in a password manager. Clear the clipboard afterward. The signed webhook secret and API keys appear in this dialog only. Closing it discards the creation response.
3. Choose **Connect Workspace** to open Overview with zero usage. Existing connections remain in the switcher. The customer and provider keys stay in tab memory. The signing secret is never needed for simulation.
4. Open **Calls → Add Call**. Send a 120-second call. Verify HTTP 201, one new call, 120 seconds and one delivery. Resend the exact duplicate and expect HTTP 200 with unchanged usage. Follow the call link to the delivery.
5. In **Webhook Receiver**, verify the signed receipt. New UUID paths start in success mode. Choose **Failure · 500** and send another new event. Observe retry delays, then find the exhausted job in **Dead Letter Queue**. Restore **Success · 200**, open that record and click **Replay**. HTTP 202 schedules a retry. Confirm DELIVERED with the same event ID and unchanged usage. For timeout recovery, select Timeout, send a new event, wait for the timeout error and restore Success before exhaustion.
6. Connect a second customer through **Add workspace**. Open **Isolation Test** and choose a record owned by the first workspace. Verify HTTP 200 for the owner and 404 for the other customer.

### Rotation, reconnecting and recovery

**Workspace Settings** shows the stored name, local display label, ID, approved receiver URL, masked customer key and provider configuration. An unapproved destination is withheld. The provider indicator describes key availability. The API verifies the actual provider hash on each submission.

Choose **Rotate Customer API Key** or **Rotate Provider API Key** and confirm. Save the one-time replacement. The tab updates its own session immediately. Other clients must switch keys. Existing calls, usage, deliveries, destinations and signing secrets stay unchanged. After provider rotation, update any old seed key in your private environment if you rely on that fallback.

After disconnect, reload or restart, connect with the saved customer key. Enter the current provider key in the masked **Event Simulator** field and click **Use key**. **Clear key** removes the tab value and permits a configured seed fallback. No browser storage is used. A lost provider key can be rotated by the authenticated customer.

For a lost customer key, a trusted local operator can call the customer rotation endpoint with the workspace UUID and `X-Operator-Key`, omitting `X-API-Key`. Use a private local client via the running Vite origin with matching Origin and Host. Store the returned replacement securely. A failed customer login cannot fall back to operator recovery. No endpoint retrieves existing keys. If a rotation response is lost, check the old key before taking further action. The server might already have committed.

### Local API contract

Use the local Vite origin for workspace POST requests. The backend requires the exact origin and host, a loopback connection and the indicated credentials. Workspace responses use `Cache-Control: no-store`. The production server exposes only the authenticated metadata read.

| Method and path | Authorization and result |
| --- | --- |
| POST `/api/workspaces/preview` | Local origin. Returns a generated UUID, proof and fixed URL. Creates no records. |
| POST `/api/workspaces` | `X-Operator-Key` with JSON `{name, preview?: {id, proof}}`. HTTP 201 returns `data` with id, name, webhookUrl, customerKey, providerKey and webhookSecret. Custom destinations are rejected. |
| GET `/api/workspaces/:id` | Owner’s `X-API-Key`. Returns id, name, approved webhookUrl or null, and providerReady. |
| POST `/api/workspaces/:id/rotate-customer-key` | Owner’s current `X-API-Key` or separate operator recovery. Returns id and customerKey under data. |
| POST `/api/workspaces/:id/rotate-provider-key` | Owner’s current `X-API-Key`. Returns id and providerKey under data. |

The server stores SHA-256 API key hashes and the existing signing secret required for HMAC. Key uniqueness checks and writes run under a short transaction lock shared with seeding. This is intended for occasional local provisioning. The operator credential is powerful, and localhost access alone does not authorize provisioning. Use a private machine, avoid recording secret-bearing responses and keep the operator key out of logs and source control.

## Local receiver setup

Start the application from the repository root with `npm run dev`. It starts Vite, Express, the PostgreSQL worker and the signed mock receiver together. Connect with a customer key. Event Simulator, Webhook Receiver and Isolation Test open immediately. Use **Add workspace** for cross-workspace checks. No access switch, additional sign-in or separate database is required.

New workspaces use `http://127.0.0.1:4000/webhooks/<workspace-uuid>`. Express, the worker and the receiver derive this exact URL from the ID. The receiver discovers new signing secrets on demand from PostgreSQL and the worker checks pending work each cycle. The original paths remain supported. The seed IDs are built in. Override an ID in `backend/.env` only when your existing local workspace uses a different UUID.

| Workspace | Default ID | Expected webhook URL | Provider key for simulation |
| --- | --- | --- | --- |
| ABC Hospital | `11111111-1111-4111-8111-111111111111` | `http://127.0.0.1:4000/webhooks/hospital` | `HOSPITAL_PROVIDER_KEY` |
| XYZ Bank | `22222222-2222-4222-8222-222222222222` | `http://127.0.0.1:4000/webhooks/bank` | `BANK_PROVIDER_KEY` |

Use `HOSPITAL_WORKSPACE_ID` and `BANK_WORKSPACE_ID` for overrides. [Check stored destinations](#inspect-and-prepare-local-destinations) before sending. A missing mapping or different destination blocks local operations for that workspace. No URL is changed automatically. Isolation Test uses authenticated customer reads and requires no receiver.

For the seeded workspaces, the keys above are optional server-side fallbacks. A provider key entered in the simulator takes priority. Stored hashes cannot recover original keys.

The unified launcher generates a private proxy credential on each start. The API communicates with the receiver over private `/controls/:tenant/mode` and `/controls/:tenant/events` routes using `X-Receiver-Token`. Restart the API and receiver together when upgrading. **Only for separately started services**, set the same independent `LOCAL_DEVELOPER_PASSWORD` in `backend/.env` for Vite, Express and the receiver. Use 20–128 random printable ASCII characters without spaces. Restart all services together. Anyone on this computer with the appropriate customer key can exercise the local controls. Use only local test workspaces and keep ports private.

| Tool | Behavior |
| --- | --- |
| Event Simulator | Sends new, duplicate, concurrent, late and conflicting calls through the real provider endpoint. Shows submitted JSON, actual responses and changes in usage and delivery counts. |
| Webhook Receiver | Switches local receivers between success, failure and timeout. Shows verification logs and runs signed, tampered, expired and duplicate probes. |
| Isolation Test | Confirms a resource exists with its owner’s key, then requests the same UUID with the selected source credentials. |

**Simulation writes to the development database.** Each accepted new call changes usage and creates a delivery. Signature probes target only the local receiver and do not change usage.

### Developer API

Connecting validates the customer key through the usage API. The browser makes no eligibility request. For approved local actions, Vite checks the loopback peer, exact origin, host and customer header before adding the private proxy credential. Express independently validates both credentials and the receiver mapping. The simulator can supply a session provider key to Express for the send operation only. Express checks the hash against the active workspace before forwarding the call to the provider API. Production builds omit Event Simulator, Webhook Receiver and Isolation Test from both navigation and routing, and production Express servers omit privileged routes.

| POST route | Purpose |
| --- | --- |
| `/developer/available` | Report whether the workspace has a receiver mapping. Retained for compatibility. |
| `/developer/authorize` | Verify the proxy and identify a receiver mapping. Optional for API clients. |
| `/developer/send` | Validate the local destination and current provider key, then forward the event to `/api/webhooks/provider` |
| `/developer/receiver` | Read the receiver mode, destination match and recent receipts |
| `/developer/mode` | Set success, failure or timeout for future attempts |
| `/developer/probe` | Run a controlled signature or deduplication check |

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
  "eventId": "evt_demo_001",
  "eventType": "call.completed",
  "callId": "call_demo_001",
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
    "providerCallId": "call_demo_001"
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

The local worker checks the configured workspace and exact loopback URL during selection, claim and before sending. A mismatch before dispatch releases the claim and restores the previous attempt count. Expired leases recover by workspace even while the URL is incompatible. A crash leaves the transmission outcome uncertain, so recovery retains the counted attempt. Eligible jobs resume after the approved URL returns. Production workers use the configured customer destinations without the local filter.

**Delivery semantics:** call persistence and usage are idempotent, while outgoing delivery permits duplicate transmissions (at-least-once retry semantics with a finite attempt budget). A worker can crash after sending but before recording success. Customers should deduplicate using the stable event ID.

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
| API cannot start | Check PostgreSQL, `backend/.env`, `NODE_ENV=development`, the database name and port. Run `npx prisma generate` from `backend/` after installing dependencies. |
| Customer connection returns 401 | Use the current customer key for that workspace. Customer, provider and operator keys serve different purposes. |
| No receiver mapping | Check that the stored destination matches its approved UUID path or configured seed mapping. Newly provisioned workspaces require no restart. |
| Simulator returns 409 | A local destination mismatch blocks submission. A provider conflict means a stored call or event disagrees with the payload. Inspect the message and submitted IDs. |
| Simulator returns 503 | Enter the current provider key for the active workspace or rotate it in Workspace Settings. |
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

## Founder walkthrough

Complete the [local receiver setup](#local-receiver-setup) for both workspaces first. The named Hospital and Bank walkthrough assumes the optional seeded workspaces; newly provisioned workspaces can be used instead by selecting their receiver cards.

| Time | Browser steps and evidence |
| --- | --- |
| 0–1 min | Connect ABC Hospital using its customer key. Note existing totals. Explain the transaction and outbox. |
| 1–2 min | Open Event Simulator. Preview a 120-second call. Send it and show HTTP 201, the internal ID and changes of +1 call, +120 seconds and +1 delivery. Inspect the related delivery and Overview. |
| 2–3 min | Return to Event Simulator. Resend the exact event. Show HTTP 200, the same internal ID and unchanged metrics. Send five concurrent copies of a fresh call. Inspect one new response and four duplicates. Explain that matching call data under another provider event ID also counts once and reserves that ID. |
| 3–4 min | Send a conflict and show 409 with no extra usage. Send a distinct late call. Compare original end time with receipt time. Calls are ordered by completion. |
| 4–5 min | In Webhook Receiver, compare the verified event ID with delivery details. In success mode run valid, tampered, expired and duplicate probes. Expect 200, 401, 401 and two 200 responses with the second receipt marked duplicate. Probes have no billing effect. |
| 5–6 min | Add XYZ Bank with its own customer key. Select Failure on the bank receiver and send a new bank event. Filter deliveries by Retrying. Show HTTP 500, attempts, stable ID and next due time. |
| 6–7 min | After five failures, open Dead Letter Queue. Note the bank delivery ID, event ID, payload and replay count. Restore Success in Webhook Receiver, reopen the same dead letter and click Replay. Show the scheduling notification, then DELIVERED with one attempt, a cleared error and one additional replay. Compare IDs, payload and Overview totals. |
| 7–8 min | Optionally choose Timeout and send another bank event. After observing the persisted timeout error, restore Success and observe automatic retry with the same outgoing event ID. |
| 8–9 min | In Isolation Test, choose bank as source and hospital as target. Select a real call, then a delivery. Show 200 owner verification and 404 from the other workspace. Try the owner or invalid credentials for 200 or 401. |
| 9–10 min | Switch back to hospital. Compare the separate totals, show [recorded results](http://127.0.0.1:5173/verification.html) and explain how stable event IDs and receiver deduplication handle ambiguous success. |

## Delivery guarantees and limitations

- This is a local application. Keep credentials and ports private. Opening the Vite site by a different hostname will fail the strict origin check.
- The simulator uses real development data. Every accepted new call changes persisted usage and creates a delivery. Simultaneous unrelated calls can also affect the comparison. Start with synthetic data and record baseline totals. The last accepted simulator payload is kept per workspace in memory.
- The receiver keeps 100 recent summaries per workspace and an in-memory set of accepted event IDs. Both reset on restart. These logs do not constitute durable attempt history. PostgreSQL retains current status, attempts and latest error.
- Overview polls every five seconds. History and details poll every two seconds. Receiver cards poll every three seconds while visible. The API health endpoint alone cannot establish worker health.
- Concurrent writes can change dashboard totals between queries. The dashboard is a live view with no shared snapshot across requests.
- A finite retry budget, failures and ambiguous responses allow both missed and repeated transmissions. Delivery order and eventual delivery are not guaranteed.
- Signing secrets are stored in PostgreSQL and used to sign outgoing webhook payloads.

Additional reference: [Full-stack SRS](Reliable-Call-Events-Full-Stack-SRS.md), [manual replay guide](MANUAL-REPLAY.md) and [frontend guide](frontend/README.md).
