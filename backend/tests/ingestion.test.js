
import {
  describe,
  it,
  expect,
  beforeEach,
  afterAll
} from 'vitest';

import request from 'supertest';

import app from '../src/app.js';
import prisma from '../src/config/database.js';

import {
  clearTestData,
  createWorkspace,
  createCallPayload
} from './helpers.js';

describe('Incoming Webhook Processing', () => {
  let workspace;

  beforeEach(async () => {
    await clearTestData();
    workspace = await createWorkspace('Test Workspace');
  });

  afterAll(async () => {
    await clearTestData();
    await prisma.$disconnect();
  });

  function sendEvent(payload) {
    return request(app)
      .post('/api/webhooks/provider')
      .set('X-Provider-Key', workspace.providerKey)
      .send(payload);
  }

  it('rolls back the call and usage when the outbox insert fails', async () => {
    const { workerConfig } = await import('../src/config/worker.js');
    const previous = workerConfig.maxAttempts;
    try {
      workerConfig.maxAttempts = null;
      await sendEvent(createCallPayload()).expect(500, {
        success: false, message: 'Internal server error'
      });
    } finally {
      workerConfig.maxAttempts = previous;
    }
    await verifyTotals(0, 0);
    expect(await prisma.processedProviderEvent.count()).toBe(0);
    expect(await prisma.call.count()).toBe(0);
    expect(await prisma.webhookDelivery.count()).toBe(0);
  });

  it('records concurrent aliases once and rejects their reuse in this workspace only', async () => {
    const first = await sendEvent(createCallPayload()).expect(201);
    const alias = createCallPayload({ eventId: 'alternate' });
    const copies = await Promise.all(Array.from({ length: 5 }, () => sendEvent(alias).expect(200)));
    for (const copy of copies) expect(copy.body.data.id).toBe(first.body.data.id);
    await sendEvent({ ...alias, callId: 'different' }).expect(409);
    await sendEvent({ ...alias, durationSeconds: 90 }).expect(409);
    expect(await prisma.processedProviderEvent.count()).toBe(2);
    expect(await prisma.call.count()).toBe(1);
    expect(await prisma.webhookDelivery.count()).toBe(1);
    await verifyTotals(1, 120);
    const other = await createWorkspace('Other');
    await request(app).post('/api/webhooks/provider').set('X-Provider-Key', other.providerKey)
      .send({ ...alias, callId: 'different' }).expect(201);
    expect(await prisma.processedProviderEvent.count()).toBe(3);
  });

  it('allows only one existing call to register a contested event ID', async () => {
    await sendEvent(createCallPayload()).expect(201);
    await sendEvent(createCallPayload({ callId: 'second', eventId: 'second' })).expect(201);
    const responses = await Promise.all(['call_test_001', 'second'].map(callId =>
      sendEvent(createCallPayload({ callId, eventId: 'shared' }))));
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.processedProviderEvent.count()).toBe(3);
    expect(await prisma.webhookDelivery.count()).toBe(2);
    await verifyTotals(2, 240);
  });

  it('backfills the original identity and timestamp for pre-migration calls', async () => {
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync('prisma/migrations/20261215000100_provider_events/migration.sql', 'utf8');
    const backfill = sql.slice(sql.indexOf('INSERT INTO'), sql.indexOf('COMMIT;')).trim();
    const old = await prisma.call.create({
      data: { workspaceId: workspace.id, providerCallId: 'legacy', providerEventId: 'old',
        durationSeconds: 0, startedAt: new Date(0), endedAt: new Date(0), createdAt: new Date(1) }
    });
    await prisma.$executeRawUnsafe(backfill);
    expect(await prisma.processedProviderEvent.findFirstOrThrow()).toMatchObject({
      callId: old.id, workspaceId: workspace.id, providerEventId: 'old', createdAt: old.createdAt
    });
    await sendEvent(createCallPayload({ eventId: 'old' })).expect(409);
  });

  it('rejects swapped key types', async () => {
    await request(app).get('/api/usage').set('X-API-Key', workspace.providerKey).expect(401);
    await request(app).post('/api/webhooks/provider').set('X-Provider-Key', workspace.apiKey)
      .send(createCallPayload()).expect(401);
  });

  it('rejects missing time zones, invalid calendar dates and reversed times', async () => {
    for (const startedAt of ['2026-12-14T10:00:00', '2026-02-30T10:00:00Z', '2026-12-14T10:03:00Z']) {
      await sendEvent(createCallPayload({ startedAt })).expect(400);
    }
    await verifyTotals(0, 0);
  });

  it('rejects malformed or oversized JSON without echoing the body', async () => {
    await sendEvent('invalid private data').type('json').expect(400, {
      success: false, message: 'Invalid JSON'
    });
    await sendEvent({ text: 'a'.repeat(65536) }).expect(413);
  });

  async function verifyTotals(calls, seconds) {
    const usage = await prisma.workspaceUsage.findUnique({
      where: {
        workspaceId: workspace.id
      }
    });

    expect(usage.totalCalls).toBe(calls);
    expect(usage.totalDurationSeconds).toBe(BigInt(seconds));

    expect(await prisma.call.count({
      where: {
        workspaceId: workspace.id
      }
    })).toBe(calls);

    expect(await prisma.webhookDelivery.count({
      where: {
        workspaceId: workspace.id
      }
    })).toBe(calls);
  }

  it('Processes a new call and creates an outbox job', async () => {
    const response = await sendEvent(createCallPayload());

    expect(response.status).toBe(201);
    expect(response.body.duplicate).toBe(false);

    await verifyTotals(1, 120);

    const delivery = await prisma.webhookDelivery.findFirst({
      where: { workspaceId: workspace.id }
    });

    expect(delivery.status).toBe('PENDING');
    expect(delivery.attempts).toBe(0);
  });

  it('Does not process the same event twice', async () => {
    const payload = createCallPayload();

    const first = await sendEvent(payload);
    const second = await sendEvent(payload);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);

    await verifyTotals(1, 120);
  });

  it('Ignores the same call with a different event ID', async () => {
    const first = await sendEvent(createCallPayload());

    const duplicate = await sendEvent(createCallPayload({
      eventId: 'evt_test_002'
    }));

    expect(first.status).toBe(201);
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);

    await verifyTotals(1, 120);
  });

    it('Handles concurrent duplicate requests', async () => {
    const payload = createCallPayload();

    const responses = await Promise.all(
        Array.from({ length: 5 }, () => sendEvent(payload))
    );

    console.log(
        'Concurrent responses:',
        responses.map(r => ({
        status: r.status,
        body: r.body
        }))
    );

    expect(
        responses.filter(r => r.status === 201)
    ).toHaveLength(1);

    expect(
        responses.filter(r => r.status === 200)
    ).toHaveLength(4);

    await verifyTotals(1, 120);
    });

  it('Rejects conflicting completed call data', async () => {
    await sendEvent(createCallPayload());

    const response = await sendEvent(createCallPayload({
      durationSeconds: 180
    }));

    expect(response.status).toBe(409);

    await verifyTotals(1, 120);
  });

  it('Rejects reuse of an event ID for a different call', async () => {
    await sendEvent(createCallPayload());

    const response = await sendEvent(createCallPayload({
      callId: 'call_different'
    }));

    expect(response.status).toBe(409);

    await verifyTotals(1, 120);
  });

  it('Handles late and out-of-order events', async () => {
    const first = await sendEvent(createCallPayload());

    const olderCall = await sendEvent(createCallPayload({
      eventId: 'evt_older',
      callId: 'call_older',
      durationSeconds: 60,
      startedAt: '2026-12-14T09:00:00Z',
      endedAt: '2026-12-14T09:01:00Z'
    }));

    expect(first.status).toBe(201);
    expect(olderCall.status).toBe(201);

    await verifyTotals(2, 180);
  });

  it('Rejects negative call duration', async () => {
    const response = await sendEvent(createCallPayload({
      durationSeconds: -100
    }));

    expect(response.status).toBe(400);

    await verifyTotals(0, 0);
  });

  it('Rejects invalid provider credentials', async () => {
    const response = await request(app)
      .post('/api/webhooks/provider')
      .set('X-Provider-Key', 'invalid-provider-key')
      .send(createCallPayload());

    expect(response.status).toBe(401);

    await verifyTotals(0, 0);
  });

  it('Allows identical provider call IDs across workspaces', async () => {
    const secondWorkspace = await createWorkspace('Second Workspace');

    const first = await sendEvent(createCallPayload());

    const second = await request(app)
      .post('/api/webhooks/provider')
      .set('X-Provider-Key', secondWorkspace.providerKey)
      .send(createCallPayload());

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    expect(await prisma.call.count()).toBe(2);

    await verifyTotals(1, 120);
  });
});
