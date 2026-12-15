# Reliable Call Events portal

Follow the [Node.js and database upgrade instructions](../README.md#start-here) before starting an existing installation. Run `npm run dev` from the repository root to start the portal, Express API, PostgreSQL worker and mock receiver together. To run only Vite, run the same command from frontend. Open http://127.0.0.1:5173 and enter an existing customer API key. Assign a local label, then add or switch workspaces in the header. The portal uses the existing development database through the API at 127.0.0.1:3000.

Follow [local developer setup](../README.md#local-developer-tools) to designate synthetic identities, configure original provider credentials in backend/.env and check destinations on 127.0.0.1:4000. Choose Enable developer tools after logging into each authorized workspace. The browser manages a separate HTTP authentication challenge with username developer. React only receives the authorized tenant name. Vite forwards /developer without injecting credentials. No frontend environment secrets are needed.

Use Event Simulator to submit a new call, resend its exact payload, send concurrent copies or test conflicts and late events. Webhook Receiver controls local modes and displays verified receipts. Isolation Test verifies the owner first, then issues a second call or delivery read using the selected source. See the [founder walkthrough](../README.md#founder-walkthrough), [test results](verification.html) and [manual Replay guide](../MANUAL-REPLAY.md).

## Customer replay

Open a DEAD_LETTER record from either delivery list. Replay uses the active customer key and the internal delivery UUID. A 202 schedules another attempt. Watch the status badge for the worker outcome. Delivery details poll every two seconds while visible. **Refresh delivery** requests a new read.

An immediate request lock prevents repeated clicks. After any result, the button waits for a successful read. Leaving the view cancels the browser request and suppresses late notifications. Check the current status before trying again because the server may already have accepted the request.

## Source map

| Path | Responsibility |
| --- | --- |
| src/main.jsx → src/Console.jsx | Entry, browser routes and in-memory sessions |
| src/context/workspace.js | Active customer session and synthetic tenant labels |
| src/components/layout/Layout.jsx | Navigation, add/switch workspace, API health |
| src/components/layout/DeveloperAccess.jsx | Local developer authorization |
| src/components/common/UI.jsx | ID copy, JSON inspector, fields, page states and pagination |
| src/components/dashboard/Charts.jsx | UTC activity and delivery status charts |
| src/components/Records.jsx | Shared tables, call details and DeliveryDetail |
| src/pages/ConnectWorkspace.jsx | Existing customer-key validation |
| src/pages/Dashboard.jsx | Metrics, charts and recent activity |
| src/pages/History.jsx | Calls, deliveries, dead-letter queue, filters and detail routes |
| src/pages/Settings.jsx | Local label and disconnect |
| src/pages/EventSimulator.jsx | Provider scenarios, comparison and response inspector |
| src/pages/WebhookReceiver.jsx | Mode controls, verification probes and local receipts |
| src/pages/IsolationTest.jsx | Ownership check and source credential test |
| src/api/customer.js | Customer reads and authenticated replay POST |
| src/api/developer.js | Protected developer requests and metric snapshots |
| src/hooks/useView.js | Abortable reads, polling and refresh freshness checks |
| src/hooks/useAction.js | Single submission and cancellation on unmount |
| src/utils/events.js | Scenario generation and form validation |
| src/console.css, src/layout.css | Base styling, responsive layouts and developer tools |
| vite.config.js | Loopback proxy for the single portal |
| package.json, package-lock.json | Script definitions and locked dependencies |
| tests/events.test.js, tests/browser.mjs | Scenario and replay unit tests and Chrome integration checks |

React Router uses full-page details with browser back and forward navigation. The entry point is main.jsx, which loads Console.jsx. Existing fetch, AbortController and CSS are retained. There is no cross-workspace query cache. React remounts the workspace tree on identity changes and aborts old work. Dashboard aggregate requests replace polling through entire lists.

Chrome checks delayed responses across navigation, workspace reconnection, failed refreshes after replay and eligibility after a successful read.

Run `npm test`, `npm run lint`, `npm run build` and `npm run test:browser` from this directory. The browser suite requires Google Chrome and a migrated reliable_call_events_test database configured in backend/.env.test. It runs the shared stack on temporary ports with fresh test credentials. Run separately from backend tests because their cleanup clears test data. The browser suite does not reset databases or change existing development destinations.
