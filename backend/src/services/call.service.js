
import { randomUUID } from 'node:crypto';
import prisma from '../config/database.js';
import { getPagination } from '../utils/query.js';
import { workerConfig } from '../config/worker.js';

export async function processCallEvent(workspaceId, event) {
  const startedAt = new Date(event.startedAt);
  const endedAt = new Date(event.endedAt);

  return prisma.$transaction(async tx => {
    // ON CONFLICT waits for competing inserts without aborting this transaction.
    const created = await tx.call.createMany({
      data: {
        workspaceId,
        providerCallId: event.callId,
        providerEventId: event.eventId,
        durationSeconds: event.durationSeconds,
        startedAt,
        endedAt
      },
      skipDuplicates: true
    });

    const call = await tx.call.findUnique({
      where: { workspaceId_providerCallId: { workspaceId, providerCallId: event.callId } }
    });
    if (!call || call.durationSeconds !== event.durationSeconds ||
        call.startedAt.getTime() !== startedAt.getTime() ||
        call.endedAt.getTime() !== endedAt.getTime()) {
      throw conflict();
    }

    const identity = { workspaceId, providerEventId: event.eventId };
    const registered = await tx.processedProviderEvent.createMany({
      data: { ...identity, callId: call.id },
      skipDuplicates: true
    });
    if (!registered.count) {
      const existing = await tx.processedProviderEvent.findUniqueOrThrow({
        where: { workspaceId_providerEventId: identity }
      });
      if (existing.callId !== call.id) throw conflict();
    }
    if (!created.count) return { call, duplicate: true };

    await tx.workspaceUsage.update({
      where: { workspaceId },
      data: {
        totalCalls: { increment: 1 },
        totalDurationSeconds: { increment: BigInt(event.durationSeconds) }
      }
    });

    const eventId = randomUUID();
    await tx.webhookDelivery.create({
      data: {
        workspaceId,
        callId: call.id,
        eventId,
        maxAttempts: workerConfig.maxAttempts,
        payload: {
          eventId,
          eventType: 'call.completed',
          workspaceId,
          callId: call.providerCallId,
          durationSeconds: call.durationSeconds,
          startedAt: startedAt.toISOString(),
          endedAt: endedAt.toISOString()
        }
      }
    });
    return { call, duplicate: false };
  });
}

function conflict() {
  return Object.assign(new Error('Conflicting call or event data'), { status: 409 });
}

export async function getCalls(workspaceId, query) {
  const { page, limit, skip } = getPagination(query);

  const where = { workspaceId };

  const [calls, total] = await Promise.all([
    prisma.call.findMany({
      where,
      skip,
      take: limit,
      orderBy: [
        { endedAt: 'desc' },
        { id: 'desc' }
      ]
    }),

    prisma.call.count({ where })
  ]);

  return {
    data: calls,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
}

export async function getCallById(workspaceId, id) {
  return prisma.call.findFirst({
    where: {
      id,
      workspaceId
    }
  });
}