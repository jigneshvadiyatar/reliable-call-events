
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  afterAll,
  vi
} from 'vitest';

import { createHmac } from 'node:crypto';
import request from 'supertest';

import app from '../src/app.js';
import prisma from '../src/config/database.js';

import {
  runWorkerTick,
  claimJob,
  recoverExpiredJobs
} from '../src/workers/webhook.worker.js';

import {
  calculateRetryDelay
} from '../src/utils/retry.js';

import {
  clearTestData,
  createWorkspace,
  createCallPayload
} from './helpers.js';

describe('Webhook Delivery and Replay', () => {
  let workspace;
  let delivery;

  beforeEach(async () => {
    await clearTestData();

    workspace = await createWorkspace('Webhook Workspace');

    const response = await request(app)
      .post('/api/webhooks/provider')
      .set('X-Provider-Key', workspace.providerKey)
      .send(createCallPayload());

    expect(response.status).toBe(201);

    delivery = await prisma.webhookDelivery.findFirstOrThrow({
      where: {
        workspaceId: workspace.id
      }
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await clearTestData();
    await prisma.$disconnect();
  });

  async function getDelivery() {
    return prisma.webhookDelivery.findUnique({
      where: { id: delivery.id }
    });
  }

  it('ignores stale success after recovery and a second claim', async () => {
    let second;
    vi.stubGlobal('fetch', async () => {
      await prisma.webhookDelivery.update({
        where: { id: delivery.id }, data: { lockedUntil: new Date(0) }
      });
      await recoverExpiredJobs();
      const recovered = await prisma.webhookDelivery.update({
        where: { id: delivery.id }, data: { nextAttemptAt: new Date(0) }
      });
      second = await claimJob(recovered);
      return new Response(null, { status: 200 });
    });
    await runWorkerTick();
    expect(second).toBeTruthy();
    expect(await getDelivery()).toMatchObject({
      status: 'PROCESSING', attempts: 2, lockToken: second.lockToken, deliveredAt: null
    });
  });

  it('dead-letters an expired final attempt and releases its lease', async () => {
    await claimJob(delivery);
    await prisma.webhookDelivery.update({
      where: { id: delivery.id }, data: { maxAttempts: 1, lockedUntil: new Date(0) }
    });
    await recoverExpiredJobs();
    expect(await getDelivery()).toMatchObject({
      status: 'DEAD_LETTER', attempts: 1, lockedUntil: null, lockToken: null
    });
  });


  it('filters delivery pages, counts matches and excludes internal fields', async () => {
    const list = (query) => request(app).get('/api/webhook-deliveries')
      .set('X-API-Key', workspace.apiKey).query(query);
    const response = await list({ status: 'PENDING', limit: 1 }).expect(200);
    expect(response.body.pagination).toEqual({ page: 1, limit: 1, total: 1, totalPages: 1 });
    expect(response.body.data[0].id).toBe(delivery.id);
    for (const field of ['lockToken', 'lockedUntil', 'workspace', 'webhookSecret']) {
      expect(response.body.data[0]).not.toHaveProperty(field);
    }
    expect((await list({ status: 'DELIVERED' })).body.pagination.total).toBe(0);
    expect((await list({ page: 2, limit: 1 })).body.data).toEqual([]);
    await list({ page: 100001 }).expect(400);
    await list({ limit: 101 }).expect(400);
    await list({ status: 'UNKNOWN' }).expect(400);
  });

  it.each([[408, 'RETRYING'], [429, 'RETRYING'], [302, 'DEAD_LETTER']])(
    'classifies HTTP %i as %s without following redirects',
    async (status, expected) => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status }));
      vi.stubGlobal('fetch', fetchMock);
      await runWorkerTick();
      expect(fetchMock.mock.calls[0][1].redirect).toBe('manual');
      expect(await getDelivery()).toMatchObject({ status: expected, lastError: 'HTTP ' + status });
    }
  );

  it('Sends a correctly signed webhook', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, { status: 200 })
    );

    vi.stubGlobal('fetch', fetchMock);

    await runWorkerTick();

    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, options] = fetchMock.mock.calls[0];

    expect(url).toBe(workspace.webhookUrl);

    const timestamp =
      options.headers['X-Webhook-Timestamp'];

    const expectedSignature = createHmac(
      'sha256',
      workspace.webhookSecret
    )
      .update(`${timestamp}.${options.body}`)
      .digest('hex');

    expect(
      options.headers['X-Webhook-Signature']
    ).toBe(`sha256=${expectedSignature}`);

    expect(
      options.headers['X-Webhook-Event-Id']
    ).toBe(delivery.eventId);

    const updated = await getDelivery();

    expect(updated.status).toBe('DELIVERED');
    expect(updated.attempts).toBe(1);
  });

  // Test 2: Exponential backoff

  it('Calculates exponential backoff correctly', () => {
    expect(calculateRetryDelay(1)).toBe(2000);
    expect(calculateRetryDelay(2)).toBe(4000);
    expect(calculateRetryDelay(3)).toBe(8000);
    expect(calculateRetryDelay(4)).toBe(16000);
    expect(calculateRetryDelay(10)).toBe(60000);
  });

  // Test 3: Retry temporary failures

  it('Schedules retries on temporary HTTP failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(null, { status: 500 })
      )
    );

    const before = Date.now();

    await runWorkerTick();

    const updated = await getDelivery();

    expect(updated.status).toBe('RETRYING');
    expect(updated.attempts).toBe(1);
    expect(updated.lastError).toBe('HTTP 500');

    expect(
      updated.nextAttemptAt.getTime()
    ).toBeGreaterThanOrEqual(before + 2000);
  });

  // Test 4: Maximum attempts and dead letter

  it('Moves exhausted deliveries to dead letter', async () => {
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        attempts: 4
      }
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(null, { status: 500 })
      )
    );

    await runWorkerTick();

    const updated = await getDelivery();

    expect(updated.status).toBe('DEAD_LETTER');
    expect(updated.attempts).toBe(5);
  });

  // Test 5: Permanent HTTP failures

  it('Does not retry permanent HTTP failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(null, { status: 400 })
      )
    );

    await runWorkerTick();

    const updated = await getDelivery();

    expect(updated.status).toBe('DEAD_LETTER');
    expect(updated.attempts).toBe(1);
  });

  // Test 6: Replay without duplicate usage

  it('Replays a failed delivery without changing usage', async () => {
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: 'DEAD_LETTER',
        attempts: 5,
        lastError: 'Previous failure'
      }
    });

    const response = await request(app)
      .post(`/api/webhook-deliveries/${delivery.id}/replay`)
      .set('X-API-Key', workspace.apiKey);

    expect(response.status).toBe(202);

    const pending = await getDelivery();

    expect(pending.status).toBe('PENDING');
    expect(pending.attempts).toBe(0);
    expect(pending.replayCount).toBe(1);
    expect(pending.eventId).toBe(delivery.eventId);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(null, { status: 200 })
      )
    );

    await runWorkerTick();

    const updated = await getDelivery();

    expect(updated.status).toBe('DELIVERED');
    expect(updated.eventId).toBe(delivery.eventId);
    expect(updated.replayCount).toBe(1);
    expect(updated.attempts).toBe(1);
    expect(updated.payload).toEqual(delivery.payload);

    const usage = await prisma.workspaceUsage.findUnique({
      where: {
        workspaceId: workspace.id
      }
    });

    expect(usage.totalCalls).toBe(1);
    expect(usage.totalDurationSeconds).toBe(120n);

    expect(await prisma.call.count()).toBe(1);
    expect(await prisma.webhookDelivery.count()).toBe(1);
  });

  // Test 7: Concurrent worker protection

  it('Prevents two workers from claiming the same job', async () => {
    const claims = await Promise.all([
      claimJob(delivery),
      claimJob(delivery)
    ]);

    expect(claims.filter(Boolean)).toHaveLength(1);

    const updated = await getDelivery();

    expect(updated.status).toBe('PROCESSING');
    expect(updated.attempts).toBe(1);
  });

  // Test 8: Worker crash recovery

  it('Recovers expired worker leases', async () => {
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: 'PROCESSING',
        attempts: 1,
        lockToken: 'crashed-worker',
        lockedUntil: new Date(Date.now() - 60000)
      }
    });

    await recoverExpiredJobs();

    const updated = await getDelivery();

    expect(updated.status).toBe('RETRYING');
    expect(updated.lockToken).toBeNull();
    expect(updated.lockedUntil).toBeNull();
  });

  // Test 9: Reject replay of delivered events

  it('Rejects replay of already delivered webhooks', async () => {
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: 'DELIVERED',
        deliveredAt: new Date()
      }
    });

    const response = await request(app)
      .post(`/api/webhook-deliveries/${delivery.id}/replay`)
      .set('X-API-Key', workspace.apiKey);

    expect(response.status).toBe(409);
  });

  // Test 10: Concurrent replay protection

  it('Prevents concurrent replay requests', async () => {
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: 'DEAD_LETTER',
        attempts: 5
      }
    });

    const responses = await Promise.all(
      Array.from({ length: 2 }, () =>
        request(app)
          .post(`/api/webhook-deliveries/${delivery.id}/replay`)
          .set('X-API-Key', workspace.apiKey)
      )
    );

    expect(
      responses.filter(r => r.status === 202)
    ).toHaveLength(1);

    expect(
      responses.filter(r => r.status === 409)
    ).toHaveLength(1);

    const updated = await getDelivery();

    expect(updated.replayCount).toBe(1);
    expect(await prisma.webhookDelivery.count()).toBe(1);
  });
});
