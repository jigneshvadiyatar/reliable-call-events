import { workerConfig } from '../config/worker.js';

export function calculateRetryDelay(attempts) {
  return Math.min(
    workerConfig.baseDelay *
      Math.pow(2, Math.max(0, attempts - 1)),
    workerConfig.maxDelay
  );
}