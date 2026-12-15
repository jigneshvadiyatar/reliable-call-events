
import { randomUUID } from 'node:crypto';
import prisma from '../config/database.js';
import { getPagination } from '../utils/query.js';
import { workerConfig } from '../config/worker.js';

export async function processCallEvent(workspaceId, event) {
  const startedAt = new Date(event.startedAt);
  const endedAt = new Date(event.endedAt);

  try {
    const call = await prisma.$transaction(async (tx) => {

      // 1. Store the unique call
      const newCall = await tx.call.create({
        data: {
          workspaceId,
          providerCallId: event.callId,
          providerEventId: event.eventId,
          durationSeconds: event.durationSeconds,
          startedAt,
          endedAt
        }
      });

      // 2. Update workspace usage atomically
      await tx.workspaceUsage.update({
        where: { workspaceId },
        data: {
          totalCalls: {
            increment: 1
          },
          totalDurationSeconds: {
            increment: BigInt(event.durationSeconds)
          }
        }
      });

      // 3. Generate outgoing event identity
      const outgoingEventId = randomUUID();

      // 4. Create a persistent webhook delivery job
        await tx.webhookDelivery.create({
            data: {
                workspaceId,
                callId: newCall.id,
                eventId: outgoingEventId,

                maxAttempts: workerConfig.maxAttempts,

                // Preserve your existing payload
                payload: {
                eventId: outgoingEventId,
                eventType: 'call.completed',
                workspaceId,
                callId: newCall.providerCallId,
                durationSeconds: newCall.durationSeconds,
                startedAt: startedAt.toISOString(),
                endedAt: endedAt.toISOString()
                }
            }
        });

      return newCall;
    });

    return {
      call,
      duplicate: false
    };

  } catch (error) {

    // Propagate unexpected database errors
    if (error.code !== 'P2002') {
      throw error;
    }

    // Check existing records outside the rolled-back transaction
    const existingCalls = await prisma.call.findMany({
      where: {
        workspaceId,
        OR: [
          { providerCallId: event.callId },
          { providerEventId: event.eventId }
        ]
      }
    });

    if (existingCalls.length === 0) {
      throw error;
    }

    const existingCall = existingCalls[0];

    const isIdenticalCall =
      existingCalls.length === 1 &&
      existingCall.providerCallId === event.callId &&
      existingCall.durationSeconds === event.durationSeconds &&
      existingCall.startedAt.getTime() === startedAt.getTime() &&
      existingCall.endedAt.getTime() === endedAt.getTime();

    if (!isIdenticalCall) {
      const conflict = new Error(
        'Conflicting call or event data'
      );

      conflict.status = 409;
      throw conflict;
    }

    return {
      call: existingCall,
      duplicate: true
    };
  }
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