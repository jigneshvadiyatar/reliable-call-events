# Manual replay implementation guide

Start at the single TODO in `frontend/src/components/Records.jsx`, component `DeliveryDetail`. The dead-letter queue and delivery history share this detail view. Only DEAD_LETTER shows the disabled button.

## Existing API

POST `/api/webhook-deliveries/:id/replay` uses the internal delivery UUID and the owning workspace’s `X-API-Key`. Send no request body. The controller returns HTTP 202 with `{ success: true, message: "Webhook replay scheduled successfully", data: delivery }`. The data is the same delivery record, normally pending, with replayCount incremented. The worker can already have claimed it by the time the response arrives.

HTTP 400 indicates a malformed UUID, 401 an invalid customer key, 404 a missing or foreign delivery, and 409 a delivery no longer eligible. A lost network response leaves the outcome uncertain.

## Checklist for your implementation

- Follow the customer fetch pattern in `frontend/src/api/customer.js` for authentication, cancellation and HTTP status handling. Its current request function is GET-only. Use only the owning customer key. Developer authorization is unrelated to this customer endpoint.
- Use the active session from `useWorkspace()`. Check eligibility, add the click handler and guard against double submission while pending. Consider confirmation before scheduling.
- On 202, acknowledge that the job was queued. Use the existing `refresh` prop supplied by `History` from `useView`. The polling hook reads persisted status. Only DELIVERED indicates successful delivery.
- Handle 401, 404, 409 and network errors clearly. Refresh state before considering a retry after an uncertain response. Cancel or ignore results after navigation or workspace changes.
- Verify on the existing synthetic bank workspace after restoring its local receiver to success. Expect one accepted request, one replayCount increment, stable IDs and payload, unchanged call and usage totals, and eventual delivery. Verify that foreign resources are inaccessible and no other status offers Replay.

No client replay request or handler is included.
