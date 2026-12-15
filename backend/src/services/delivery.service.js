import prisma from '../config/database.js';
import { getPagination, validateId } from '../utils/query.js';

const allowedStatuses = [
  'PENDING',
  'PROCESSING',
  'RETRYING',
  'DELIVERED',
  'DEAD_LETTER'
];

const deliverySelect = {
  id: true,
  callId: true,
  workspaceId: true,
  eventId: true,
  payload: true,
  status: true,
  attempts: true,
  maxAttempts: true,
  nextAttemptAt: true,
  lastAttemptAt: true,
  lastError: true,
  deliveredAt: true,
  replayCount: true,
  createdAt: true,
  updatedAt: true
};

export async function getDeliveries(
  workspaceId,
  query,
  forcedStatus
) {
  const { page, limit, skip } = getPagination(query);

  const status = forcedStatus ?? query.status;

  if (
    status !== undefined &&
    !allowedStatuses.includes(status)
  ) {
    const error = new Error('Invalid delivery status');
    error.status = 400;
    throw error;
  }

  const where = {
    workspaceId,
    ...(query.callId !== undefined ? { callId: validateId(query.callId) } : {}),
    ...(status ? { status } : {})
  };

  const [deliveries, total] = await Promise.all([
    prisma.webhookDelivery.findMany({
      where,
      skip,
      take: limit,
      select: deliverySelect,
      orderBy: [
        { createdAt: 'desc' },
        { id: 'desc' }
      ]
    }),

    prisma.webhookDelivery.count({ where })
  ]);

  return {
    data: deliveries,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
}

export async function getDeliveryById(
  workspaceId,
  id
) {
  return prisma.webhookDelivery.findFirst({
    where: {
      id,
      workspaceId
    },
    select: deliverySelect
  });
}


export async function replayDelivery(workspaceId, id) {
  const result = await prisma.webhookDelivery.updateMany({
    where: {
      id,
      workspaceId,
      status: 'DEAD_LETTER'
    },

    data: {
      status: 'PENDING',

      attempts: 0,

      nextAttemptAt: new Date(),

      lastAttemptAt: null,

      lastError: null,

      deliveredAt: null,

      lockedUntil: null,

      lockToken: null,

      replayCount: {
        increment: 1
      }
    }
  });

  if (result.count === 0) {
    const delivery = await prisma.webhookDelivery.findFirst({
      where: {
        id,
        workspaceId
      },
      select: {
        id: true,
        status: true
      }
    });

    if (!delivery) {
      const error = new Error('Delivery not found');
      error.status = 404;
      throw error;
    }

    const error = new Error(
      'Only dead-letter deliveries can be replayed'
    );

    error.status = 409;
    throw error;
  }

  return getDeliveryById(workspaceId, id);
}
