# Reliable Call Events — Full-Stack Implementation Blueprint

**Version:** 2.0 · **Updated:** 15 December 2026 · **Author:** Jignesh Vadiyatar  
**Project:** RANA AI practical assignment  
**Repository:** https://github.com/jigneshvadiyatar/reliable-call-events  
**Audience:** Developer and AI coding assistants (Cursor, Claude Code, ChatGPT, etc.)

## 1. Context, objectives and scope

This document supersedes the original `Reliable-Call-Events-Detailed-SRS.md` in the repository. It preserves the original backend requirements and expands the scope to include a functional frontend, following the founder's request during the 15 December interview. The founder confirmed that React or Next.js is acceptable and requested a follow-up Google Meet demonstration after the UI is complete. No new submission deadline was specified.

The service receives mocked `call.completed` events from a phone-call provider. Events may arrive twice, late, concurrently or out of order. It stores one completed call per workspace/provider call ID, maintains usage, and forwards signed notifications to customer endpoints with durable retries, dead-letter inspection and authorized replay. The UI must make these behaviors demonstrable without Postman. Workspace isolation must be enforced by the server and proven by tests.

### 1.1 Current baseline — do not rebuild

- Backend implementation exists and was pushed to GitHub. The README was updated on `main` in commit `4b35030`.
- Developer's local test run on 15 December reported **30/30 tests passed** (three suites, 20.47 seconds). This is historical evidence, not a new test run or a guarantee of production readiness.
- Successful signed delivery, retry exhaustion, dead-letter listing and manual replay were verified manually. Signature header presence was checked manually; signature correctness was tested by independent HMAC computation.
- Frontend is new work. A standalone local mock receiver and receiver-side signature verification are still to be implemented; the previous manual demo used Webhook.site. Do not claim these already exist.
- Repository restructuring into `backend/` and `frontend/` is agreed but not confirmed complete. Inspect the working tree before moving anything.
- Existing routes, schema, transaction logic, tenant predicates, response shapes and tests are the compatibility baseline. The original document's proposed offset pagination, generic error envelope and retry-all-non-2xx policy are superseded by the actual implementation described below.

### 1.2 In scope

P0: working React dashboard; credential-based workspace connection; tenant-specific calls, usage, delivery lists and details; event simulator; duplicate/concurrent/late event demonstrations; retry and dead-letter visibility; manual replay; safe workspace switching; testable local receiver with failure/recovery controls; backend regression tests and reproducible run instructions.

P1: responsive refinements, activity charts, richer delivery details, demo isolation panel, frontend automated tests and a small aggregate dashboard endpoint if useful. Prioritize a working complete demo over visual complexity.

Out of scope: real telephony, AI calling agents, paid integrations, actual invoicing/payment, monthly billing, registration, RBAC, cloud deployment, enterprise admin console, Redis, RabbitMQ, microservices, public webhook destination registration. Do not add these without approval.

## 2. Technology and environment

| Layer | Selection |
| --- | --- |
| Backend | Node.js 22.19 (previous local runtime), JavaScript ES modules, Express, Zod |
| Database | PostgreSQL 16 Alpine, Docker/WSL, Prisma 6.19.3 and matching client |
| Worker | PostgreSQL durable outbox, separate Node process, built-in fetch and crypto |
| Frontend | React + Vite, JavaScript JSX, Tailwind CSS |
| UI support | React Router DOM, Axios, TanStack Query, Recharts, Lucide React, Sonner; shadcn/ui optional if compatible with JS configuration |
| Tests | Vitest and Supertest (existing backend); React Testing Library / Vitest or equivalent for targeted frontend tests |
| Development | Windows PowerShell for npm; WSL/Docker for database; DBeaver for inspection |
| Ports | Frontend 5173, backend 3000, PostgreSQL host 5542, demo receiver 4000 |

Use the installed/locked versions where present. Check Node compatibility before choosing new dependencies. Do not convert backend or frontend application code to TypeScript just because a generated Prisma config is `.ts`. Keep frontend dependencies minimal and avoid adding a second component framework.

## 3. Repository structure and migration plan

One Git repository, not nested repositories:

```text
reliable-call-events/
├── .git/                        # preserve existing Git history
├── .gitignore
├── README.md
├── Reliable-Call-Events-Full-Stack-Implementation-Blueprint.md
├── backend/
│   ├── src/
│   │   ├── config/
│   │   ├── controllers/
│   │   ├── middlewares/
│   │   ├── routes/
│   │   ├── services/
│   │   ├── utils/
│   │   ├── workers/
│   │   ├── app.js
│   │   ├── server.js
│   │   └── worker.js
│   ├── prisma/                  # schema, migrations, seed
│   ├── tests/
│   ├── scripts/                 # proposed local mock receiver
│   ├── docker-compose.yml
│   ├── prisma.config.ts
│   ├── vite.config.js           # existing backend Vitest config
│   ├── .env.example
│   ├── .env.test.example
│   ├── package.json
│   └── package-lock.json
└── frontend/
    ├── src/
    │   ├── api/                 # HTTP client and resource modules
    │   ├── components/
    │   │   ├── layout/
    │   │   ├── common/
    │   │   └── dashboard/
    │   ├── context/             # workspace credential/session state
    │   ├── hooks/
    │   ├── pages/
    │   ├── utils/
    │   ├── Console.jsx
    │   └── main.jsx
    ├── index.html
    ├── vite.config.js
    ├── package.json
    └── package-lock.json
```

Inspect `git status` and existing files before moving. Preserve `.env` and `.env.test` locally, `.git`, migrations, root README and existing data. Move backend configuration and files together. Reinstall backend dependencies with `npm ci` if needed and run all existing tests after the move. Never run `docker compose down -v`, reset Prisma or delete database volumes. Moving Compose into `backend/` can change its project/volume identity: inspect the existing container and named volume, reuse the existing project name or explicitly reference the existing volume if necessary. Do not touch SeatSync or its host port 5432. Update README paths after restructuring. Do not push or delete unrelated files without explicit authorization.

## 4. System architecture

```mermaid
flowchart LR
    U[React customer dashboard] -->|Customer key| A[Express API]
    S[Explicit demo provider simulator] -->|Provider key| A
    A --> T[Authentication and validation]
    T --> X[Atomic ingestion transaction]
    X --> C[(Call)]
    X --> B[(WorkspaceUsage)]
    X --> O[(WebhookDelivery outbox)]
    A --> C
    A --> B
    A --> O
    O --> W[Background worker]
    W -->|HMAC signed POST| R[Customer receiver]
    W --> O
    U -->|Authorized replay| A
    D[Local-only demo controls] --> R
```

Separate provider and customer credentials. The API commits call, usage and outbox together before acknowledging ingestion. The worker claims committed jobs in a short DB operation, sends HTTP outside the transaction, then conditionally records the result. UI polls persisted state; it does not perform worker logic. A duplicate event does not enqueue another delivery.

## 5. Backend requirements and data model (preserve)

### 5.1 Database schema

Use the existing `prisma/schema.prisma` and migrations as the implementation source of truth. Internal IDs are PostgreSQL UUIDs; timestamps are UTC instants; durations are integer seconds.

| Model | Fields / responsibilities |
| --- | --- |
| Workspace | id, name, unique apiKeyHash, unique providerKeyHash, webhookUrl, webhookSecret, createdAt, updatedAt; owns calls, usage and deliveries |
| Call | id, workspaceId, providerCallId, providerEventId, durationSeconds, startedAt, endedAt, createdAt; immutable completed call |
| ProcessedProviderEvent | id, workspaceId, providerEventId, callId, createdAt. Unique per workspace and event ID, linked by callId and workspaceId |
| WorkspaceUsage | id, unique workspaceId, totalCalls Int, totalDurationSeconds BigInt, updatedAt; one aggregate row per workspace |
| WebhookDelivery | id, workspaceId, callId, unique stable eventId UUID, immutable payload Json, status, attempts, maxAttempts, nextAttemptAt, lastAttemptAt, lastError, deliveredAt, lockedUntil, lockToken, replayCount, createdAt, updatedAt |

Constraints: Call unique `(workspaceId, providerCallId)`, `(workspaceId, providerEventId)`, `(id, workspaceId)`; delivery unique `(callId, workspaceId)` and composite FK `(callId, workspaceId)` to Call. Indexes: Call `(workspaceId, endedAt)`; delivery `(status, nextAttemptAt)`, `(status, lockedUntil)`, `(workspaceId, status)`. Status enum: PENDING, PROCESSING, RETRYING, DELIVERED, DEAD_LETTER. Composite FK ensures write consistency, not read authorization.

### 5.2 Backend functional requirements

- **BE-01 Authentication:** separate high-entropy provider and customer keys, SHA-256 hashes for lookup; middleware derives `req.workspaceId` from the key, not user input. Tenant-scope all read/write queries. Foreign and missing resources return 404. Seed two separate tenants, ABC Hospital and XYZ Bank, with zero usage and distinct secrets; re-seed must not reset existing data.
- **BE-02 Atomic ingestion:** validate with Zod; one Prisma interactive transaction inserts Call, registers its provider event ID, atomically increments usage, creates a PENDING WebhookDelivery. Acknowledge 201 only after commit. No HTTP send within transaction. Skip duplicate inserts and compare tenant-scoped call/event identifiers, timestamps and duration. Identical data → 200 duplicate; conflict → 409; unknown error propagates. Never weaken unique constraints or atomicity to pass tests. Prisma currently uses maxWait 10s and timeout 15s after a locally observed P2028; not a throughput guarantee.
- **BE-03 Late events:** no chronological watermark; distinct older completed calls are accepted, stored with original times, and counted. Conflicting corrections are rejected. Register accepted alternate IDs against the same call. Historical unrecorded aliases cannot be backfilled. Outgoing ordering is not guaranteed.
- **BE-04 Worker:** poll due PENDING/RETRYING rows where attempts < maxAttempts. Conditional atomic claim sets PROCESSING, increments attempts and sets lease/token. Send outside transaction. Finalize only if token and state match. Recover expired leases to RETRYING or DEAD_LETTER; clear lock fields. Bound work, avoid overlapping polling loops, graceful shutdown. The worker processes a batch with bounded concurrency.
- **BE-05 Signing:** serialize outgoing payload once, sign `timestamp + "." + rawBody` with HMAC-SHA256 and tenant secret. Send stable event ID, Unix seconds timestamp and `sha256=<hex>` signature headers. Timestamp/signature can change per attempt. Receivers should verify raw bytes, freshness and constant-time signature match; dedupe stable event IDs. Never expose signing secrets in API/UI.
- **BE-06 Retry:** 2xx → DELIVERED. Network/timeout, 408, 429, 5xx → retry; other non-2xx (including redirects) → DEAD_LETTER immediately. Default five total attempts, delays 2/4/8/16 seconds, capped at 60 seconds; persist nextAttemptAt. Actual time includes polling/network. On exhaustion move DEAD_LETTER and stop automatic sends. Store sanitized lastError. Success clears lastError and records deliveredAt.
- **BE-07 Replay:** only owning tenant's DEAD_LETTER row; atomic conditional update resets attempts, sets PENDING and due now, clears previous error/delivery/lock timestamps, increments replayCount. Preserve same ID, outgoing event ID, payload and call ID. No additional call/usage/outbox row. Return 202; foreign/missing 404, invalid state 409. UI must not interpret 202 as delivered.
- **BE-08 Semantics:** exactly one durable business effect per accepted call, not exactly-once network delivery. Delivery uses bounded at-least-once retry semantics, not a guarantee of success to a permanently unavailable receiver. A crash after remote success before local commit can cause a repeat.

### 5.3 Environment defaults

Backend `.env.example` (local credentials only):

```dotenv
PORT=3000
NODE_ENV=development
DATABASE_URL="postgresql://postgres:postgres@localhost:5542/reliable_call_events?schema=public"
WEBHOOK_MAX_ATTEMPTS=5
WEBHOOK_BASE_DELAY_MS=2000
WEBHOOK_MAX_DELAY_MS=60000
WEBHOOK_TIMEOUT_MS=5000
WEBHOOK_LEASE_MS=30000
WORKER_POLL_MS=1000
WORKER_BATCH_SIZE=10
WORKER_CONCURRENCY=3
```

Lease must exceed timeout. Test DB is `reliable_call_events_test` on port 5542. Keep `.env`, `.env.test`, credentials, dependencies and coverage out of Git. Commit example files only. Do not put credentials in frontend `VITE_*` variables: they are exposed in browser builds.

## 6. Existing API contract — frontend integration source of truth

Base API `http://localhost:3000`. Prefer a Vite development proxy forwarding `/api` and `/health` to this server. Use relative URLs in frontend. For deployed environments, configure same-origin routing or an explicit allowed-origin CORS policy; never allow broad CORS with credentials by default.

| Method | Path | Auth | Success |
| --- | --- | --- | --- |
| GET | /health | None | 200 |
| POST | /api/webhooks/provider | X-Provider-Key | 201 new, 200 duplicate |
| GET | /api/calls | X-API-Key | 200 |
| GET | /api/calls/:id | X-API-Key | 200 |
| GET | /api/usage | X-API-Key | 200 |
| GET | /api/webhook-deliveries | X-API-Key | 200 |
| GET | /api/webhook-deliveries/dead-letter | X-API-Key | 200 |
| GET | /api/webhook-deliveries/:id | X-API-Key | 200 |
| POST | /api/webhook-deliveries/:id/replay | X-API-Key | 202 |

Customer and provider clients must send only their respective credentials. IDs in details/replay routes are internal UUIDs. List query parameters: `page` default 1 (max 100000), `limit` default 20 (max 100); delivery list also accepts `status`. Response:

```json
{"data":[],"pagination":{"page":1,"limit":20,"total":0,"totalPages":0}}
```

Calls sorted endedAt descending then ID; deliveries sorted createdAt descending then ID. UI uses returned pagination rather than hard-coded row count. Backend currently has no search/date filter endpoints: if implemented, explicitly add and test them, or label client filtering as current-page only. Do not present partial page filtering as whole-workspace search.

### 6.1 Ingestion payload and response

```json
{
  "eventId":"evt_demo_001",
  "eventType":"call.completed",
  "callId":"call_demo_001",
  "durationSeconds":120,
  "startedAt":"2026-12-14T10:00:00Z",
  "endedAt":"2026-12-14T10:02:00Z"
}
```

IDs trimmed, 1–255 chars; duration integer 0–2147483647; timestamps ISO with timezone and end >= start. Optional workspaceId must match authenticated provider tenant (otherwise 403). Duration is supplied billable/connected time; do not force it to equal elapsed wall time. JSON limit 64 KB.

```json
{"data":{"id":"<internal-call-uuid>","providerCallId":"call_demo_001"},"duplicate":false}
```

First request 201; identical duplicate 200 with `duplicate:true` and same internal ID. Conflicts 409.

### 6.2 Usage, delivery and errors

```json
{"data":{"workspaceId":"<workspace-uuid>","totalCalls":1,"totalDurationSeconds":"120","updatedAt":"2026-12-14T10:02:00.000Z"}}
```

Keep `totalDurationSeconds` as string or BigInt for exact arithmetic; use bounded conversion only for chart rendering. Do not treat it as a floating-point billing amount. Delivery detail response is `{data: delivery}`; replay is `{success:true,message:"Webhook replay scheduled successfully",data:delivery}`. Delivery data contains id, callId (internal UUID), workspaceId, eventId, payload, status, attempts, maxAttempts, nextAttemptAt, lastAttemptAt, lastError, deliveredAt, replayCount, createdAt, updatedAt. For provider call ID use `payload.callId`. Lock token not returned. Outgoing payload fields: eventId, eventType, workspaceId, callId (provider ID), durationSeconds, startedAt, endedAt.

Current errors use `{success:false,message:"..."}`; validation may also include `errors`. Handle 400 invalid input, 401 missing/invalid key, 403 provider mismatch, 404 missing/foreign resource, 409 conflict, 413 body size, 500 unexpected. Do not invent the prior proposed nested error format. Handle network failure separately.

## 7. Frontend design and user experience

### 7.1 Visual direction

Professional SaaS monitoring dashboard inspired by Stripe/Svix-style interfaces, not a clone. Dark navy sidebar (`#111827`), light gray content (`#F8FAFC`), white cards, subtle borders (`#E2E8F0`), indigo primary (`#4F46E5`), readable dark text. Use a modern system font or Inter, consistent 8px spacing, 10–12px corner radius, restrained shadows and Lucide icons. Status colors: green DELIVERED, amber RETRYING, red DEAD_LETTER, blue PROCESSING, gray PENDING; always include text labels. Desktop-first for live demo, responsive sidebar/drawer on smaller screens, scrollable tables, accessible form labels and keyboard focus. Avoid decorative gradients, dummy KPIs, unnecessary avatars or fake operational status.

Layout: fixed/collapsible sidebar (Overview, Call History, Event Simulator, Webhook Deliveries, Dead Letter Queue, Settings), header with current workspace, connection status, refresh and disconnect, main content area with page title/description and actions. Use real backend values only. Display API health separately from worker status; `/health` does not prove worker is running. No fake charts, attempt history or success messages.

### 7.2 Screen map

| Route | Screen | Main action |
| --- | --- | --- |
| /connect | Connect workspace | Validate customer key |
| / | Overview | Monitor usage and delivery states |
| /calls | Call History | List and inspect completed calls |
| /simulator | Event Simulator (demo-only) | Generate, resend and test provider events |
| /deliveries | Webhook Deliveries | Inspect status and retry scheduling |
| /dead-letters | Dead Letter Queue | Replay failed jobs |
| /settings | Workspace Settings | View connection and demo receiver information; disconnect |

Protected routes redirect to /connect when no validated customer session exists. Simulator is explicitly separate from normal customer features. A development-only demo controls section may be included on simulator or settings. Unknown routes show a simple not-found screen.

### 7.3 FE-01 — Workspace connection and switching (P0)

- Connect screen: product name, short explanation, masked customer key input, optional user-entered display label, Connect button, validation/error state. `GET /api/usage` with X-API-Key validates credentials and obtains authoritative workspaceId.
- Support ABC Hospital and XYZ Bank demo sessions by entering their independently seeded keys. The label is local display metadata: current usage API does not return workspace name. Do not derive permission from the label or dropdown.
- Workspace selector shows already connected sessions; add another workspace through the connection form. Default memory-only credential storage; reload may require reconnecting. Never hard-code keys, put them in build environment, URL, logs, or persistent browser storage. Mask inputs, do not display raw keys in a response inspector.
- Switching must cancel/invalidate old in-flight queries, clear selection/drawers and namespace cache by authenticated workspace plus session generation (not raw key). Never briefly show A's data when B is selected. Prevent stale mutation results from overwriting another workspace's screen.
- Invalid customer key → 401 message; disconnect clears keys and cached data. Provider key is separately entered in demo-only simulator; never use customer key for ingress. A provider key mismatch must not silently change the connected customer session.

### 7.4 FE-02 — Overview dashboard (P0)

Primary KPI cards: Total Calls, Total Usage (seconds and human-friendly duration), Delivered Webhooks, Dead Letters. Secondary: Pending, Processing, Retrying counts and delivery status breakdown. Show recent calls and recent webhook deliveries, each linking to their detail views. Activity chart (P1): calls by completion date over last 7 calendar days; indicate chosen timezone and use endedAt, not receipt date. Status donut/bar (P1): counts derived from all matching jobs.

Data source: `/api/usage`, `/api/calls`, `/api/webhook-deliveries`. For accurate status totals, request each status with `limit=1` and read `pagination.total`; optionally a dedicated authenticated stats endpoint (section 8). Do not compute lifetime totals from the first page. Chart can aggregate all relevant paginated data for a small demo, or use server-side aggregates. For large data, avoid unbounded downloads; omit chart or label sample scope until aggregate endpoint exists. Loading skeletons, empty state, last refreshed timestamp, refresh button and error/retry affordance.

### 7.5 FE-03 — Call History (P0)

Paginated table with provider call ID, duration, started/ended times, received/created time; row click opens detail drawer. Drawer: internal ID, provider event ID, workspace ID, original timestamps and duration, copy ID action. Do not claim delivery state is a call state; all calls are completed. Use `/api/calls?page=...&limit=...` and `/api/calls/:id`. Page size choices 10/20/50. Provide current-page search if no server search; label accordingly. Display total from pagination and clear empty results. Optional cross-workspace detail request tester belongs in explicit demo mode, not general UI.

### 7.6 FE-04 — Event Simulator (P0)

Explicit development/demo tool, visually distinguished from customer operations. Split layout: left form, right request/response and usage comparison. Form fields: eventType fixed `call.completed`, eventId, callId, durationSeconds, startedAt, endedAt, masked provider key; optionally show connected workspace ID and include it in payload to guard against sending to the wrong demo workspace. Generate unique IDs with `crypto.randomUUID()` or a timestamp/random suffix. Default timestamps use current time and duration; maintain exact submitted payload for resend. Validate according to backend. Display JSON body (without secrets) and actual HTTP status, latency, response body, duplicate flag and internal call ID.

Required actions:

1. **Generate new event:** generate fresh IDs and valid timestamps; do not send until requested.
2. **Send event:** POST provider API. Read usage before and after via connected customer's API, invalidate relevant queries. If mismatched provider identity returns 403, display it clearly.
3. **Resend exact event:** resend the stored payload with identical IDs/timestamps/duration, not regenerated timestamps. Expect 200 duplicate; usage unchanged.
4. **Send 5 concurrent copies:** send identical immutable payload via Promise.allSettled, not sequential awaits. Display counts by status and each actual response. For a fresh call expect one 201/four 200; if already ingested, all five should be duplicates. No fabricated success; show unexpected failures. Compare usage before/after (demo baseline assumes no other concurrent distinct activity).
5. **Generate late event:** fresh IDs, endedAt older than a recent accepted call, valid start/duration; demonstrate new 201 and correct usage. Do not confuse old timestamp with duplicate.
6. **Conflict example:** reuse an accepted call ID with changed duration or timestamps; show real 409, no increment.

Avoid double-click accidental sends with a busy flag, except explicit concurrent demo. Disable automatic mutation retries; manual retry should reuse exact payload when outcome ambiguous. UI response cards must be driven by actual API, never frontend-only deduplication or simulated successful status.

### 7.7 FE-05 — Webhook Deliveries (P0)

Tabs/filters: All, PENDING, PROCESSING, RETRYING, DELIVERED, DEAD_LETTER. Server-side status filter and pagination. Columns: event ID (truncated with copy), provider call ID from payload, status badge, attempts/maxAttempts, last attempt, next retry (only RETRYING), last error, details. Poll every ~2 seconds while screen active; stop on disconnect/unmount, allow manual refresh, avoid overlapping requests. No polling of hidden views unnecessarily. Show stale data warning on failed refresh, not fabricated updates.

Detail drawer: event and delivery IDs, payload JSON, status, attempts, lastAttemptAt, nextAttemptAt if relevant, deliveredAt, lastError, replayCount, timestamps. Optional countdown to next retry is an estimate based on server timestamp, not a guarantee. Do not invent HTTP status history or attempt-by-attempt timeline; schema stores current state, last error and timestamps, not durable per-attempt history. A state diagram can illustrate the possible lifecycle, clearly distinguish it from actual recorded history.

### 7.8 FE-06 — Dead Letter Queue and manual replay (P0)

Use `/api/webhook-deliveries/dead-letter?page=...&limit=...`. Show failed event, attempts, error and last attempted timestamp. Row action: Replay. Confirmation explains existing event is requeued, not a new call. Disable action while pending. POST replay endpoint with customer's key, no body. On 202 display “Replay queued” and refresh lists, detail, usage, stats. Poll actual delivery status until DELIVERED, RETRYING or DEAD_LETTER. Handle 404/409 gracefully (job may have changed). Preserve event ID and show replayCount increment. Demonstrate unchanged usage and row counts; do not remove row optimistically before server acceptance. If the endpoint remains down, replay can fail again.

### 7.9 FE-07 — Settings (P0 minimal)

Read-only session metadata: local display name, authoritative workspace ID, connected/disconnected state, masked key indicator, disconnect/change workspace. Existing API does not expose or update workspace webhook URL; do not pretend there is a settings API. Show configured receiver address only if returned by a deliberately added safe endpoint or explicit demo configuration. Do not expose signing secret, key hashes or provider credentials. Production URL editing is out of scope. Failure/recovery controls are demo-only, separate from customer settings.

### 7.10 FE-08 — Isolation demo (P1, strongly recommended)

Allow an explicit test of requesting an internal call/delivery UUID copied from Workspace A while using B's validated customer session. Display actual 404, then switch back and show 200. Optionally test unauthorized replay with foreign ID; no tenant spoofing or frontend mock. Never expose all tenant records through an unscoped endpoint just for the demo. Existing backend automated isolation tests remain mandatory.

## 8. Minimal backend additions for frontend

Inspect before editing. Existing APIs must remain backward compatible; avoid changes to ingestion/worker behavior unless fixing a verified bug. Vite proxy is sufficient for local browser integration; no unnecessary CORS dependency. New endpoint options below are proposed additions, not existing routes.

### 8.1 Optional dashboard stats and workspace metadata (P1)

If needed, add authenticated `GET /api/dashboard/stats` using tenant-scoped queries: usage, counts for every delivery state, and 7-day call counts by endedAt (UTC day boundaries). Return explicit date bucket labels and totals. Use BigInt string for duration. Add tests for tenant scoping and aggregate correctness. Existing list APIs with `pagination.total` suffice for initial implementation. Optional `GET /api/workspace` returns only id/name (and a safe configured webhook URL if intentionally exposed); no secrets/hashes. Prefer avoiding these endpoints until existing UI integration works.

### 8.2 Controlled mock receiver (P0 demo support, new)

Build a separate Node/Express local-only process under `backend/scripts/mock-receiver.js` (or equivalent), add `npm run mock:receiver`. Bind to loopback port 4000. Seed URLs already point to `/webhooks/hospital` and `/webhooks/bank`; configure these via trusted local setup if previously changed to Webhook.site. Never make arbitrary webhook URL registration available. No real customer data.

- Each workspace has independent receiver mode: success (200), failure (500), timeout (delay > 5s); optionally permanent failure (400). Select mode deterministically; default hospital success, bank failure for demo. Recovery switches bank to success without changing the stored receiver URL.
- Receiver must use raw request body for HMAC verification before parsing, read timestamp and signature, enforce a demo freshness window (e.g. 300s), compare equal-length buffers with timingSafeEqual, verify header event ID matches signed payload, and reject missing/invalid signature. Obtain tenant signing secrets from a server-side local configuration or trusted DB lookup, never browser or committed files. Validate receiver path maps to the expected tenant. Limit body size. Do not log secrets.
- Keep bounded local in-memory received-event records for demo only; record event ID, timestamp, status, signature-valid result and duplicate marker. Deduplicate successfully accepted event IDs; failed attempts must not be marked accepted. A repeat of an already accepted event can return 2xx without repeating side effects. Explicitly document that mock dedupe/logs are not durable across restarts.
- Demo controls: GET mode/status, POST mode change, GET bounded recent received-event summaries. Use a separate loopback-only dev control surface or backend dev-only proxy guarded by an explicit `DEMO_MODE=true` and a separate high-entropy demo-control token entered at runtime. Validate mode and tenant allowlist; reject arbitrary URLs. Disable control routes outside local development/demo. Do not put control token in `VITE_*`, committed code, URL or logs. Receiver HTTP ingestion remains HMAC authenticated. If control integration is blocked, use a local CLI to switch mode and clearly document it; do not fake UI controls.
- Add Vite proxy for demo control routes only when enabled and prevent production builds from exposing dev tools. Show actual receiver mode and accepted-event evidence in demo UI; never expose HMAC secret. If using Webhook.site temporarily, use synthetic payloads and do not claim it verifies signatures.

## 9. Frontend implementation architecture

- `api/client.js`: Axios instance using relative API base; customer/provider request helpers take explicit session credential; timeout and normalized error extraction. Never attach both credential types automatically. Avoid logging headers. Abort/cancel stale requests.
- `api/calls.api.js`, `usage.api.js`, `webhooks.api.js`, optional `demo.api.js`: small functions for the contracts in section 6.
- `context/WorkspaceContext.jsx`: validated sessions, active workspace, connection/disconnection and session epoch. Keep credentials memory-only. Demo provider credential isolated from customer state.
- TanStack Query: query keys include workspace/session identity and filters, e.g. `["deliveries", workspaceId, sessionEpoch, status, page, limit]`. Invalidate affected queries on successful mutations. Disable queries without valid auth, clear old caches on switch/disconnect. Avoid placeholder data from another tenant. Use polling only for visible delivery/overview screens, and bounded read retry (do not retry 401/403/404/409).
- Components: AppShell, Sidebar, Header, StatCard, StatusBadge, DataTable, Pagination, DetailDrawer, JsonViewer, LoadingSkeleton, EmptyState, ErrorState, ConfirmDialog. Pages own feature orchestration; shared components are presentation-focused.
- Routing: protected layout, connect page, explicit demo-only simulator/settings controls. Use React Router. Frontend validation is UX only; backend remains authority.
- Styling: Tailwind utilities and reusable components; use shadcn/ui only if it simplifies rather than adds setup overhead. Ensure forms, dialogs and tables have accessible labels, contrast, keyboard behavior and responsive layout.

## 10. Implementation phases and acceptance gates

| Phase | Work | Done when |
| --- | --- | --- |
| F0 | Inspect repository, restructure safely if needed | Backend preserved, 30 existing tests rerun successfully or actual failures documented |
| F1 | Initialize React/Vite, styling, routing, proxy, app shell | UI opens, /health reachable through proxy, no secrets committed |
| F2 | Workspace connect/switch and API clients | Both independent sessions work; no stale tenant data |
| F3 | Overview, usage, call history/details | Real records, correct pagination, accurate counters |
| F4 | Event simulator | New/duplicate/concurrent/late/conflict scenarios use real APIs and show usage evidence |
| F5 | Delivery table/details and dead letters/replay | Status polling and replay work against persistent worker state |
| F6 | Local mock receiver and demo controls | Actual failure, signature verification, recovery and replay demonstrable without DB editing or Postman |
| F7 | UI tests, security review, polish, README | Regression tests and acceptance checklist, reproducible fresh setup |
| F8 | Final demonstration | Full-stack run instructions and working end-to-end flow ready for founder follow-up |

Do not mark a phase complete before its gate is verified. Implement in small steps; no unrelated refactors.

## 11. Testing and acceptance criteria

### 11.1 Existing backend regression suite

Run from backend directory after restructuring: `npm test`. Existing test setup loads `.env.test`, guards local host/port/database and cleans only test data. Vitest file parallelism disabled; test/hook timeout 30s. Three suites, 10 tests each:

- `isolation.test.js`: B reads own call; A cannot read/list B calls, usage isolated; A cannot read/list B deliveries, replay B or list B dead letters; provider workspace mismatch; missing/invalid customer keys.
- `ingestion.test.js`: valid new call/outbox, repeated event, same call with alternate event ID, five concurrent requests (one new/four duplicate), conflicting duration, stored event ID reuse for another call, late/out-of-order calls, negative duration, invalid provider key, same external IDs across tenants.
- `webhook.test.js`: correct signature, backoff/cap, temporary 500 retry, exhaustion, permanent 400, replay unchanged usage/payload, concurrent claim, expired lease recovery, reject delivered replay, concurrent replay.

Original acceptance goals retained as additional tests where not already covered: forced rollback after insertion; wrong key type; invalid timestamp cases; actual receiver tampered body/signature rejection; actual timeout and ambiguous remote success with receiver deduplication; stale token cannot finalize after recovery; exhausted expired lease; retry then recovery. Do not label these as already passed. The original proposal suggested ten concurrent requests; existing automated test uses five. Larger concurrency/load tests are separate.

### 11.2 Frontend / full-stack acceptance scenarios

| ID | Scenario | Expected result |
| --- | --- | --- |
| UI-01 | Connect valid A key; invalid key | A dashboard; invalid gives clear 401, no protected data |
| UI-02 | Switch A → B during request | Only B records/counters, no A flash or stale response |
| UI-03 | New 120-second event | 201, one call, usage delta +1/+120, one delivery |
| UI-04 | Resend exact event | 200 duplicate, same internal ID, unchanged usage/job count |
| UI-05 | Five concurrent copies of fresh event | Actual one 201/four 200, one business effect |
| UI-06 | Older distinct call | 201; history ordered by endedAt; correct usage |
| UI-07 | Conflicting call data | 409; usage unchanged |
| UI-08 | Healthy receiver | Signed webhook accepted; real DELIVERED, attempts 1 |
| UI-09 | Receiver returns 500 | Real RETRYING state, increasing attempts, scheduled retry, eventually DEAD_LETTER |
| UI-10 | Recover receiver, replay | 202 queued, same event ID/payload, replayCount +1, actual DELIVERED; usage unchanged |
| UI-11 | Replay non-dead-letter | No incorrect success; 409 if state changes between display and request |
| UI-12 | Cross-workspace UUID read/replay | Actual 404; no foreign details or mutation |
| UI-13 | Pagination/status filters | Correct results/totals; counts not derived from incomplete page |
| UI-14 | API down, empty data, invalid form | Clear loading/error/empty states; no fake results |
| UI-15 | Tampered body/signature | Local receiver rejects; no successful acceptance recorded |
| UI-16 | Refresh/disconnect and browser inspection | No persisted plaintext credentials, no cached foreign data, no secret in bundle/logs |
| UI-17 | Narrow viewport and keyboard navigation | Sidebar/table/drawer usable; clear labels/focus |
| UI-18 | Production/demo separation | Demo controls disabled outside explicit local mode |

Use frontend component tests for form validation, response rendering, duplicate/resend preserving payload, workspace switch cache isolation, and replay button state. Use mocked API responses for UI unit/integration tests only, not the live demo. Run at least one real end-to-end manual sequence with actual API, worker, DB and receiver; browser automation optional if available. Report actual outputs, failed cases and limitations. Build frontend (`npm run build`) and verify it compiles. Check API/worker logs and browser console for unexpected errors.

## 12. Local run instructions (target after restructure)

From repository root, open terminal in `backend/`, copy `.env.example` to `.env` only if missing. Start existing Docker container safely (inspect existing Compose volume/project first), then run `npm ci`, `npx prisma generate`, `npx prisma migrate deploy`, `npm run seed` for fresh database only. Existing seed skips existing workspaces, so preserve previously generated credentials; do not reset DB to recover them. Document safe local credential rotation if needed, not a new public key endpoint.

```powershell
# Terminal 1 — backend
cd backend
npm run dev
```

```powershell
# Terminal 2 — worker
cd backend
npm run worker
```

```powershell
# Terminal 3 — proposed mock receiver (once implemented)
cd backend
npm run mock:receiver
```

```powershell
# Terminal 4 — frontend
cd frontend
npm ci
npm run dev
```

Open http://localhost:5173, connect using a seeded customer key. Keep actual provider key for simulator and demo-control token separate. Create test DB if missing (inside existing Docker container): `psql -U postgres -d postgres -c "CREATE DATABASE reliable_call_events_test;"`. Copy `.env.test.example` to `.env.test` if missing. In backend PowerShell temporarily set `DATABASE_URL` to test DB, run `npx prisma migrate deploy`, remove temporary variable, then `npm test`. Verify database name before migration/cleanup. Update README with exact commands that exist after implementation, including frontend proxy and receiver controls.

## 13. Follow-up interview demonstration (target ~10 minutes)

1. **Overview (1 min):** explain provider → API → PostgreSQL transaction → outbox → worker → customer; show dashboard and workspace selector.
2. **Ingestion (2 min):** generate 120-second event via UI, show 201, history/usage, resend same payload and show 200 with unchanged usage.
3. **Concurrency/late events (1 min):** send five copies of a fresh event; show one new call. Submit an older distinct call and show acceptance.
4. **Delivery (2 min):** show actual signed receipt and DELIVERED. Trigger failing endpoint early, inspect RETRYING and dead-letter attempts. Use existing failed job if necessary to avoid spending demo time on retry delays.
5. **Recovery/replay (1 min):** switch receiver to success, replay existing dead letter, show same event ID, incremented replayCount and unchanged usage.
6. **Isolation (1 min):** copy A call UUID, switch B, request it and show 404. Switch A and show 200.
7. **Tests and tradeoffs (2 min):** show test output, code entry points and transaction/worker logic. Explain DB constraints, leases, HMAC and bounded at-least-once delivery. Mention genuine limitations and improvements.

Do not demonstrate invented UI metrics, fake receiver responses or unimplemented features. If UI is incomplete, explicitly say which parts are working. Keep Fintech and SeatSync separate from this assignment.

## 14. Security, reliability and production limitations

- Workspace-scoped authorization on every data query and mutation. Frontend role/route guards are UX, not security. No credential or signing secret exposure. Use TLS and secret management/rotation in production.
- Demo controls are local-only and explicitly gated; no arbitrary destination URL, no unscoped admin endpoint. Production needs SSRF protections including URL/DNS/IP checks and redirect policy, rate limits and stronger authentication.
- Current usage is lifetime aggregate, not a billing ledger. Alternate provider IDs are recorded. Usage corrections and strict delivery ordering are unsupported. Consider PostgreSQL RLS as defense in depth.
- Persistent polling is appropriate for assignment; high-throughput tuning/broker, retry jitter, Retry-After handling, durable attempt history, metrics/alerts and retention are future work.
- Existing logs are operational state, not a full audit trail. Do not fabricate per-attempt timestamps or latency.
- Real HTTP delivery cannot guarantee exactly once. Receiver deduplication and stable event identity reduce ambiguity. Mock receiver dedupe can be in-memory only if documented.
- No unmeasured performance claims. Historical 30/30 tests do not imply full coverage or production readiness. UI completion and end-to-end results must be separately verified.

## 15. Instructions for AI coding assistants

Read this document and inspect actual repository, git status, schema/migrations, package scripts, routes, controllers, services, worker and tests before changing files. If actual repository differs from this blueprint, preserve working behavior and report the discrepancy. Start from the existing backend, not a regenerated project. Use JavaScript ES modules/JSX and existing Prisma/DB configuration. Do not install unnecessary infrastructure or frameworks.

Implement the frontend phases in order. Use real APIs, not hard-coded dashboard data or a local-only fake backend. Keep credentials separate and tenant cache isolated. Use clear readable components and comments explaining decisions, not syntax. Add minimal backend changes only where needed, with backward compatibility and tests. Do not loosen authorization, uniqueness, atomicity, locking or retry limits. Do not automatically migrate/reset/delete existing database or modify SeatSync. Preserve user changes; no secrets or build artifacts in Git; no commit/push without authorization.

For each phase report changed files, what was implemented, actual test/build commands and results, remaining blockers and any deviations. If you cannot run a command, give it to the developer instead of inventing output. Keep README accurate and maintain a final demonstration checklist. Prioritize P0 full-stack functionality before optional charts or visual polish.

**Initial task for coding agent:** Inspect repository layout and report whether restructuring is complete. Verify backend tests, initialize or inspect React frontend, then implement F1 and F2. Continue sequentially through F8 only after each acceptance gate. Do not regenerate or replace the working backend.
