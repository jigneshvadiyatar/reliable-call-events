
import { randomUUID } from 'node:crypto';

import prisma from '../config/database.js';
import { workerConfig } from '../config/worker.js';
import { sendWebhook } from '../services/webhook.service.js';
import { calculateRetryDelay } from '../utils/retry.js';

// Only the local worker supplies this scope. Non-local jobs stay untouched.
function destinations(tenants) {
  if (!tenants) return {}
  return { OR: [...tenants.values()].map(({ id, webhookUrl }) => ({
    workspaceId: id, workspace: { webhookUrl }
  })) }
}

// Find pending and retryable jobs
export async function getPendingJobs(tenants) {
  return prisma.webhookDelivery.findMany({
    where: {
      ...destinations(tenants),
      status: {
        in: ['PENDING', 'RETRYING']
      },
      nextAttemptAt: {
        lte: new Date()
      },
      attempts: {
        lt: prisma.webhookDelivery.fields.maxAttempts
      }
    },
    orderBy: [
      { nextAttemptAt: 'asc' },
      { id: 'asc' }
    ],
    take: workerConfig.batchSize
  });
}

// Atomically claim a job
export async function claimJob(job, tenants) {
  const now = new Date();
  const lockToken = randomUUID();

  const result = await prisma.webhookDelivery.updateMany({
    where: {
      ...destinations(tenants),
      id: job.id,
      status: {
        in: ['PENDING', 'RETRYING']
      },
      nextAttemptAt: {
        lte: now
      },
      attempts: {
        equals: job.attempts,
        lt: job.maxAttempts
      },
      maxAttempts: job.maxAttempts
    },
    data: {
      status: 'PROCESSING',
      attempts: {
        increment: 1
      },
      lastAttemptAt: now,
      lockedUntil: new Date(
        now.getTime() + workerConfig.lease
      ),
      lockToken
    }
  });

  if (result.count !== 1) {
    return null;
  }

  return prisma.webhookDelivery.findFirst({
    where: {
      ...destinations(tenants),
      id: job.id,
      status: 'PROCESSING',
      lockToken
    },
    include: {
      workspace: {
        select: {
          webhookUrl: true,
          webhookSecret: true
        }
      }
    }
  });
}

// Process a webhook delivery
export async function processJob(job, tenants) {
  const delivery = await claimJob(job, tenants);

  if (!delivery) {
    return;
  }

  // Check the actual URL returned with the claim before any HTTP request.
  if (tenants && delivery.workspace.webhookUrl !== tenants.get(delivery.workspaceId)?.webhookUrl) return;
  const result = await sendWebhook(delivery);

  let updateData;

  if (result.success) {
    updateData = {
      status: 'DELIVERED',
      deliveredAt: new Date(),
      lastError: null
    };

  } else if (
    !result.retryable ||
    delivery.attempts >= delivery.maxAttempts
  ) {
    updateData = {
      status: 'DEAD_LETTER',
      lastError: result.error
    };

  } else {
    const delay = calculateRetryDelay(
      delivery.attempts
    );

    updateData = {
      status: 'RETRYING',
      nextAttemptAt: new Date(
        Date.now() + delay
      ),
      lastError: result.error
    };
  }

  const updated = await prisma.webhookDelivery.updateMany({
    where: {
      id: delivery.id,
      status: 'PROCESSING',
      lockToken: delivery.lockToken
    },
    data: {
      ...updateData,
      lockedUntil: null,
      lockToken: null
    }
  });

  if (updated.count === 1) {
    console.log({
      eventId: delivery.eventId,
      workspaceId: delivery.workspaceId,
      status: updateData.status,
      attempts: delivery.attempts,
      httpStatus: result.statusCode,
      lastError: result.error,
      nextAttemptAt: updateData.nextAttemptAt
    });
  } else {
    console.warn(
      `Stale worker result ignored: ${delivery.id}`
    );
  }
}

// Recover jobs after worker crashes
export async function recoverExpiredJobs(tenants) {
  const now = new Date();

  const expiredJobs = await prisma.webhookDelivery.findMany({
    where: {
      ...destinations(tenants),
      status: 'PROCESSING',
      lockedUntil: {
        lte: now
      }
    },
    take: workerConfig.batchSize
  });

  for (const job of expiredJobs) {
    const exhausted = job.attempts >= job.maxAttempts;

    const delay = calculateRetryDelay(job.attempts);

    const recovered = await prisma.webhookDelivery.updateMany({
      where: {
        ...destinations(tenants),
        id: job.id,
        status: 'PROCESSING',
        lockToken: job.lockToken,
        lockedUntil: {
          lte: now
        }
      },
      data: {
        status: exhausted
          ? 'DEAD_LETTER'
          : 'RETRYING',

        nextAttemptAt: exhausted
          ? now
          : new Date(Date.now() + delay),

        lastError: 'Worker lease expired',
        lockToken: null,
        lockedUntil: null
      }
    });

    if (recovered.count === 1) {
      console.log({
        message: 'Expired job recovered',
        jobId: job.id,
        status: exhausted
          ? 'DEAD_LETTER'
          : 'RETRYING'
      });
    }
  }
}

// Execute one worker cycle
export async function runWorkerTick(tenants) {
  await recoverExpiredJobs(tenants);

  const jobs = await getPendingJobs(tenants);

  for (const job of jobs) {
    try {
      await processJob(job, tenants);
    } catch (error) {
      console.error(
        'Job processing failed:',
        job.id,
        error.code || error.name
      );
    }
  }
}
