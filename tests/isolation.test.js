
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
