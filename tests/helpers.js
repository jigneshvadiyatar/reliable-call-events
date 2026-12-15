
import prisma from '../src/config/database.js';

import {
  generateApiKey,
  hashApiKey
} from '../src/utils/crypto.js';

export async function clearTestData() {
  const database = new URL(process.env.DATABASE_URL);

  if (
    process.env.NODE_ENV !== 'test' ||
    database.pathname !== '/reliable_call_events_test' ||
    database.port !== '5542' ||
    !['localhost', '127.0.0.1'].includes(database.hostname)
  ) {
    throw new Error('Unsafe database cleanup prevented');
  }

  await prisma.$transaction([
    prisma.webhookDelivery.deleteMany(),
    prisma.call.deleteMany(),
    prisma.workspaceUsage.deleteMany(),
    prisma.workspace.deleteMany()
  ]);
}

export async function createWorkspace(name) {
  const apiKey = generateApiKey();
  const providerKey = generateApiKey();
  const webhookSecret = generateApiKey();

  const workspace = await prisma.workspace.create({
    data: {
      name,
      apiKeyHash: hashApiKey(apiKey),
      providerKeyHash: hashApiKey(providerKey),
      webhookSecret,
      webhookUrl: 'http://localhost:4000/webhooks/test',

      usage: {
        create: {
          totalCalls: 0,
          totalDurationSeconds: 0n
        }
      }
    }
  });

  return {
    ...workspace,
    apiKey,
    providerKey
  };
}

export function createCallPayload(overrides = {}) {
  return {
    eventId: 'evt_test_001',
    eventType: 'call.completed',
    callId: 'call_test_001',
    durationSeconds: 120,
    startedAt: '2026-12-14T10:00:00Z',
    endedAt: '2026-12-14T10:02:00Z',
    ...overrides
  };
}
