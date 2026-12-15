# Reliable Call Events portal

Follow the [Node.js and database upgrade instructions](../README.md#start-here) before starting an existing installation. Run `npm run dev` from the repository root to start the portal, Express API, PostgreSQL worker and mock receiver together. To run only Vite, run the same command from frontend. Open http://127.0.0.1:5173 and enter an existing customer API key. Assign a local label, then add or switch workspaces in the header. The portal uses the existing development database through the API at 127.0.0.1:3000.

The [local receiver setup](../README.md#local-receiver-setup) lists the two built-in workspace IDs, expected destinations and provider settings. In local development all eight pages open after customer login. Receiver cards use each connected workspace’s own key. The simulator targets the active workspace. Configuration errors appear on the affected page. Isolation Test works with any connected sessions. The root launcher supplies a private proxy credential automatically. Production builds omit the three local links, routes and controls.

History pages correct invalid page numbers and remove unknown status filters. Changes to display labels and simulator reports leave polling schedules intact.

Use Event Simulator to submit a new call, resend its exact payload, send concurrent copies or test conflicts and late events. Webhook Receiver controls local modes and displays verified receipts. Isolation Test verifies the owner first, then issues a second call or delivery read using the selected source. See the [founder walkthrough](../README.md#founder-walkthrough), [test results](verification.html) and [manual Replay guide](../MANUAL-REPLAY.md).

## Create a workspace

Follow the [operator setup and walkthrough](../README.md#workspace-creation-and-credentials). Set a separate `LOCAL_OPERATOR_KEY` in the server’s ignored environment, restart once and choose **Create Workspace** from Connect or Add workspace. The modal displays a server-generated loopback URL. Enter the name and operator key, then save the customer key, provider key and signing secret securely before choosing **Connect Workspace**. Closing the dialog discards its response.

Use **Calls → Add Call** to open the existing simulator. Send a call, inspect usage and signed receipts, then test retries, dead letters and Manual Replay. Connect a second customer to verify isolation. The receiver discovers UUID paths automatically. No new environment entries are needed per workspace.

Workspace Settings displays the stored name separately from the tab label. Confirm rotation of either API key and save the replacement once. The active session changes immediately. Other clients must reconnect with the new key. After reload, enter the saved provider key in Event Simulator and click **Use key**. Only the send operation forwards this optional key. The browser keeps keys in memory and clears the session on disconnect. Production excludes local creation and rotation controls.

## Customer replay

Open a DEAD_LETTER record from either delivery list. Replay uses the active customer key and the internal delivery UUID. A 202 schedules another attempt. Watch the status badge for the worker outcome. Delivery details poll every two seconds while visible. **Refresh delivery** requests a new read.

An immediate request lock prevents repeated clicks. After any result, the button waits for a successful read. Leaving the view cancels the browser request and suppresses late notifications. Check the current status before trying again because the server may already have accepted the request.

## Source map

| Path | Responsibility |
| --- | --- |
| src/main.jsx → src/Console.jsx | Entry, browser routes and in-memory sessions |
| src/context/workspace.js | Active customer session and connected workspaces |
| src/components/layout/Layout.jsx | Navigation, add/switch workspace, API health |
| src/components/common/UI.jsx | ID copy, JSON inspector, fields, page states and pagination |
| src/components/dashboard/Charts.jsx | UTC activity and delivery status charts |
| src/components/Records.jsx | Shared tables, call details and DeliveryDetail |
| src/pages/ConnectWorkspace.jsx | Customer-key validation and creation entry point |
| src/components/WorkspaceDialog.jsx | Creation, rotation confirmation and one-time credential display |
| src/api/workspaces.js | Workspace preview, creation and rotation requests |
| src/pages/Dashboard.jsx | Metrics, charts and recent activity |
| src/pages/History.jsx | Calls, deliveries, dead-letter queue, filters and detail routes |
| src/pages/Settings.jsx | Workspace metadata, label, rotation and disconnect |
| src/pages/EventSimulator.jsx | Provider scenarios, comparison and response inspector |
| src/pages/WebhookReceiver.jsx | Mode controls, verification probes and local receipts |
| src/pages/IsolationTest.jsx | Ownership check and source credential test |
| src/api/customer.js | Customer reads and authenticated replay POST |
| src/api/developer.js | Protected developer requests and metric snapshots |
| src/hooks/useView.js | Abortable reads, polling and refresh freshness checks |
| src/hooks/useAction.js | Single submission and cancellation on unmount |
| src/utils/events.js | Scenario generation and form validation |
| src/console.css, src/layout.css | Base styling, responsive layouts and local pages |
| vite.config.js | Loopback proxy and server-side local authentication |
| package.json, package-lock.json | Script definitions and locked dependencies |
| tests/events.test.js, tests/browser.mjs, tests/workspaces.mjs | Scenario and replay unit tests and Chrome integration checks |

React Router uses full-page details with browser back and forward navigation. The entry point is main.jsx, which loads Console.jsx. Existing fetch, AbortController and CSS are retained. There is no cross-workspace query cache. React remounts the workspace tree on identity changes and aborts old work. Dashboard aggregate requests replace polling through entire lists.

Chrome checks delayed responses across navigation, workspace reconnection, failed refreshes after replay and eligibility after a successful read.

Run `npm test`, `npm run lint`, `npm run build` and `npm run test:browser` from this directory. The browser suite requires Google Chrome and a migrated reliable_call_events_test database configured in backend/.env.test. It runs the shared stack on temporary ports with fresh test credentials. Run separately from backend tests because their cleanup clears test data. The browser suite does not reset databases or change existing development destinations.
