import 'dotenv/config';

function positiveInteger(name, fallback) {
  const value = Number(process.env[name] ?? fallback);

  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid configuration: ${name}`);
  }

  return value;
}

export const workerConfig = {
  maxAttempts: positiveInteger(
    'WEBHOOK_MAX_ATTEMPTS', 5
  ),

  baseDelay: positiveInteger(
    'WEBHOOK_BASE_DELAY_MS', 2000
  ),

  maxDelay: positiveInteger(
    'WEBHOOK_MAX_DELAY_MS', 60000
  ),

  timeout: positiveInteger(
    'WEBHOOK_TIMEOUT_MS', 5000
  ),

  lease: positiveInteger(
    'WEBHOOK_LEASE_MS', 30000
  ),

  pollInterval: positiveInteger(
    'WORKER_POLL_MS', 1000
  ),

  concurrency: positiveInteger('WORKER_CONCURRENCY', 3),

  batchSize: positiveInteger(
    'WORKER_BATCH_SIZE', 10
  )
};

if (workerConfig.lease <= workerConfig.timeout) {
  throw new Error(
    'Worker lease must exceed webhook timeout'
  );
}