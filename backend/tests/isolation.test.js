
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

describe('Workspace Isolation', () => {
  let workspaceA;
  let workspaceB;
  let callB;
  let deliveryB;

  beforeEach(async () => {
    await clearTestData();

    workspaceA = await createWorkspace('Workspace A');
    workspaceB = await createWorkspace('Workspace B');

    const response = await request(app)
      .post('/api/webhooks/provider')
      .set('X-Provider-Key', workspaceB.providerKey)
      .send(createCallPayload());

    expect(response.status).toBe(201);

    callB = await prisma.call.findFirstOrThrow({
      where: {
        workspaceId: workspaceB.id
      }
    });

    deliveryB = await prisma.webhookDelivery.findFirstOrThrow({
      where: {
        workspaceId: workspaceB.id
      }
    });
  });

  afterAll(async () => {
    await clearTestData();
    await prisma.$disconnect();
  });

  it('aggregates UTC calls, duration and lifetime statuses within one workspace', async () => {
    const end = new Date()
    const startedAt = new Date(end.getTime() - 120000).toISOString()
    await request(app).post('/api/webhooks/provider').set('X-Provider-Key', workspaceA.providerKey)
      .send(createCallPayload({ startedAt, endedAt: end.toISOString() })).expect(201)
    const path = '/api/dashboard/stats'
    await request(app).get(path).expect(401)
    const { body: { data } } = await request(app).get(path).set('X-API-Key', workspaceA.apiKey).expect(200)
    expect(data.usage).toMatchObject({ workspaceId: workspaceA.id, totalCalls: 1, totalDurationSeconds: '120' })
    expect(data.counts).toEqual({ PENDING: 1, RETRYING: 0, DELIVERED: 0, PROCESSING: 0, DEAD_LETTER: 0 })
    expect(data.activity).toHaveLength(7)
    expect(data.activity.reduce((sum, item) => sum + item.calls, 0)).toBe(1)
    expect(data.activity.at(-1)).toEqual({ date: end.toISOString().slice(0,10), calls: 1, seconds: '120' })
  })

  it('filters related delivery by a validated tenant-owned call ID', async () => {
    const query = (ws, id) => request(app).get('/api/webhook-deliveries')
      .set('X-API-Key', ws.apiKey).query({ callId: id })
    await query(workspaceA, 'invalid').expect(400)
    expect((await query(workspaceA, callB.id)).body.pagination.total).toBe(0)
    expect((await query(workspaceB, callB.id)).body.data[0].id).toBe(deliveryB.id)
  })

  it('Workspace B can read its own call', async () => {
    const response = await request(app)
      .get(`/api/calls/${callB.id}`)
      .set('X-API-Key', workspaceB.apiKey);

    expect(response.status).toBe(200);
    expect(response.body.data.id).toBe(callB.id);
  });

  it('Workspace A cannot read Workspace B call', async () => {
    const response = await request(app)
      .get(`/api/calls/${callB.id}`)
      .set('X-API-Key', workspaceA.apiKey);

    expect(response.status).toBe(404);
  });

  it('Workspace A cannot list Workspace B calls', async () => {
    const response = await request(app)
      .get('/api/calls')
      .set('X-API-Key', workspaceA.apiKey);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(0);
    expect(response.body.pagination.total).toBe(0);
  });

  it('Workspace usage is isolated', async () => {
    const responseA = await request(app)
      .get('/api/usage')
      .set('X-API-Key', workspaceA.apiKey);

    const responseB = await request(app)
      .get('/api/usage')
      .set('X-API-Key', workspaceB.apiKey);

    expect(responseA.status).toBe(200);
    expect(responseB.status).toBe(200);

    expect(responseA.body.data.totalCalls).toBe(0);
    expect(responseA.body.data.totalDurationSeconds).toBe('0');

    expect(responseB.body.data.totalCalls).toBe(1);
    expect(responseB.body.data.totalDurationSeconds).toBe('120');
  });

  it('Workspace A cannot read Workspace B delivery', async () => {
    const response = await request(app)
      .get(`/api/webhook-deliveries/${deliveryB.id}`)
      .set('X-API-Key', workspaceA.apiKey);

    expect(response.status).toBe(404);
  });

  it('Workspace A cannot list Workspace B deliveries', async () => {
    const response = await request(app)
      .get('/api/webhook-deliveries')
      .set('X-API-Key', workspaceA.apiKey);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(0);
    expect(response.body.pagination.total).toBe(0);
  });

  it('Workspace A cannot replay Workspace B delivery', async () => {
    await prisma.webhookDelivery.update({
      where: { id: deliveryB.id },
      data: { status: 'DEAD_LETTER' }
    });

    const response = await request(app)
      .post(`/api/webhook-deliveries/${deliveryB.id}/replay`)
      .set('X-API-Key', workspaceA.apiKey);

    expect(response.status).toBe(404);

    const delivery = await prisma.webhookDelivery.findUnique({
      where: { id: deliveryB.id }
    });

    expect(delivery.status).toBe('DEAD_LETTER');
    expect(delivery.replayCount).toBe(0);
  });

  it('Workspace A cannot list Workspace B dead letters', async () => {
    await prisma.webhookDelivery.update({
      where: { id: deliveryB.id },
      data: { status: 'DEAD_LETTER' }
    });

    const response = await request(app)
      .get('/api/webhook-deliveries/dead-letter')
      .set('X-API-Key', workspaceA.apiKey);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(0);
  });

  it('Provider cannot submit events for another workspace', async () => {
    const response = await request(app)
      .post('/api/webhooks/provider')
      .set('X-Provider-Key', workspaceA.providerKey)
      .send(createCallPayload({
        workspaceId: workspaceB.id
      }));

    expect(response.status).toBe(403);
  });

  it('Rejects missing and invalid customer API keys', async () => {
    const missing = await request(app)
      .get('/api/calls');

    const invalid = await request(app)
      .get('/api/calls')
      .set('X-API-Key', 'invalid-key');

    expect(missing.status).toBe(401);
    expect(invalid.status).toBe(401);
  });
});
