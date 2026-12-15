import crypto from 'node:crypto';

export function generateApiKey() {
    return crypto.randomBytes(32).toString('hex')
}

export function hashApiKey(apiKey) {
    return crypto
        .createHash('sha256')
        .update(apiKey)
        .digest('hex');
}

export function generateWebhookSignature(
  payload,
  secret,
  timestamp
) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`)
    .digest('hex');
}