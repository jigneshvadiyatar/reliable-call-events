
import 'dotenv/config';

import prisma from './config/database.js';

import { workerConfig } from './config/worker.js';

import { runWorkerTick } from './workers/webhook.worker.js';

import { setTimeout as sleep } from 'node:timers/promises';

let running = true;

async function startWorker() {
  await prisma.$connect();

  console.log('PostgreSQL connected successfully');
  console.log('Webhook worker started');

  console.log({
    pollInterval: workerConfig.pollInterval,
    batchSize: workerConfig.batchSize,
    maxAttempts: workerConfig.maxAttempts,
    baseDelay: workerConfig.baseDelay,
    timeout: workerConfig.timeout,
    lease: workerConfig.lease
  });

  while (running) {
    try {
      await runWorkerTick();
    } catch (error) {
      console.error('Worker cycle failed:', error);
    }

    if (running) {
      await sleep(workerConfig.pollInterval);
    }
  }
}

function shutdown() {
  if (!running) {
    return;
  }

  console.log('Worker shutting down...');
  running = false;
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

startWorker()
  .catch((error) => {
    console.error('Worker startup failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    console.log('Database disconnected');
  });
