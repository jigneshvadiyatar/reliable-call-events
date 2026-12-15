import {
  generateWebhookSignature
} from '../utils/crypto.js';

import {
  workerConfig
} from '../config/worker.js';

export async function sendWebhook(delivery) {
  const payload = JSON.stringify(delivery.payload);

  const timestamp = Math.floor(
    Date.now() / 1000
  ).toString();

  const signature = generateWebhookSignature(
    payload,
    delivery.workspace.webhookSecret,
    timestamp
  );

  try {
    const response = await fetch(
      delivery.workspace.webhookUrl,
      {
        method: 'POST',

        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Event-Id': delivery.eventId,
          'X-Webhook-Timestamp': timestamp,
          'X-Webhook-Signature': `sha256=${signature}`
        },

        body: payload,

        signal: AbortSignal.timeout(
          workerConfig.timeout
        ),

        redirect: 'manual'
      }
    );

    const result = {
      success: response.ok,
      retryable:
        response.status === 408 ||
        response.status === 429 ||
        response.status >= 500,

      statusCode: response.status,

      error: response.ok
        ? null
        : `HTTP ${response.status}`
    };

    // We only need the HTTP status.
    if (response.body) {
      await response.body.cancel().catch(() => {});
    }

    return result;

  } catch (error) {
    return {
      success: false,
      retryable: true,
      statusCode: null,
      error:
        error.name === 'TimeoutError' ||
        error.name === 'AbortError'
          ? 'Webhook request timed out'
          : 'Webhook connection failed'
    };
  }
}