# Manual webhook replay

Customers can schedule another delivery from **Dead Letter Queue** or **Webhook Deliveries**. Both routes use [DeliveryDetail](frontend/src/components/Records.jsx). The action appears only for a DEAD_LETTER record in the active workspace. Developer authorization is needed only for the local simulator and receiver controls.

## Local demonstration

1. Follow the [local setup](README.md#local-developer-tools) and start the stack with `npm run dev` at the repository root. Use the synthetic XYZ Bank workspace with its loopback receiver.
2. Enable developer tools. In Webhook Receiver, select **Failure · 500** for XYZ Bank. In Event Simulator, send a new event.
3. Follow the call in Webhook Deliveries until all five attempts fail. Record the Overview call count and total duration. Open the delivery in Dead Letter Queue and note its IDs, stored payload, HTTP 500 error and replay count.
4. Restore **Success · 200** in Webhook Receiver. Changing modes leaves the dead letter untouched. Reopen it and click **Replay** once.
5. Expect “Webhook replay scheduled successfully.” Watch the badge for DELIVERED and verify one attempt, no latest error and one more replay. Compare the original IDs, payload and usage. Inspect the verified receipt in Webhook Receiver.

## API and worker

[replayDelivery](frontend/src/api/customer.js) sends a bodyless POST using the delivery UUID from the detail record.

```http
POST /api/webhook-deliveries/<delivery-uuid>/replay
X-API-Key: <active-workspace-customer-key>
```

HTTP 202 returns `{ success: true, message: "Webhook replay scheduled successfully", data: delivery }`. The server conditionally updates the same workspace-owned row to PENDING, resets attempts to zero, clears errors and locks, sets the next attempt due now and increments replayCount. The original outgoing event ID, payload, call and usage stay unchanged.

The worker claims the row and sends the signed webhook. Concurrent deliveries can finish in any order. A mismatched local destination pauses sending until the approved URL is restored. Replay does not ingest a provider event or register another provider ID. The UI reads persisted status. Fast processing can skip visible PENDING or PROCESSING states. Failures can return the delivery to RETRYING and eventually DEAD_LETTER. Receivers should deduplicate by outgoing event ID.

## Request safety and recovery

- `handleReplay` stores an AbortController in a React ref before sending. This blocks a second click immediately. React state shows **Scheduling...** while the POST runs.
- After success or error, `refresh()` starts a new read. [usePolling](frontend/src/hooks/useView.js) tracks the refresh revision so an older response cannot re-enable Replay. A failed read keeps Replay locked until polling or **Refresh delivery** succeeds. Visible delivery details poll every two seconds.
- Switching workspace or leaving the detail page unmounts the component, aborts its request and ignores late results. The server may have committed already. Reopen the delivery to check.
- HTTP 400 means invalid ID, 401 requires reconnecting, 404 means missing or inaccessible and 409 means the delivery is no longer eligible. For a server error, network failure or 15-second timeout, check status and replay count before retrying. The browser never resubmits automatically.
- The lock applies to one mounted view. The server enforces eligibility across tabs and customers. A 202 confirms scheduling only.

Run `npm run test:browser` from `frontend/` after the backend tests finish. The [browser test](frontend/tests/browser.mjs) uses disposable test workspaces and a loopback receiver.
