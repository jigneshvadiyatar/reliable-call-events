import { randomBytes, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { localConfig } from '../src/config/local.js';
import { createReceiver } from '../scripts/receiver.js';
import app from '../src/app.js';
import prisma from '../src/config/database.js';
import { runWorkerTick, claimJob, recoverExpiredJobs } from '../src/workers/webhook.worker.js';
import { sendWebhook } from '../src/services/webhook.service.js';
import { clearTestData, createWorkspace, createCallPayload } from './helpers.js';

const token = randomBytes(32).toString('hex');
const env = { NODE_ENV: 'development', LOCAL_DEVELOPER_TOOLS: 'true', LOCAL_DEVELOPER_PASSWORD: randomBytes(24).toString('hex') };
const headers = { 'X-Demo-Token': token };
let workspace, receiver, tenants;

beforeEach(async () => {
  await clearTestData();
  workspace = await createWorkspace('Local receiver');
  tenants = new Map([
    ['hospital', { id: workspace.id, secret: workspace.webhookSecret }],
    ['bank', { id: 'other', secret: randomBytes(32).toString('hex') }]
  ]);
  receiver = createReceiver(tenants, 5000, token);
});

afterAll(async () => {
  await clearTestData();
  await prisma.$disconnect();
});

async function events() {
  const res = await request(receiver).get('/demo/hospital/events').set(headers).expect(200);
  return res.body.data;
}

function setMode(mode) {
  return request(receiver).post('/demo/hospital/mode').set(headers).send({ mode });
}

it('restricts receiver controls to local demo mode, allowed paths and valid tokens', async () => {
  const path = '/demo/bank/mode';
  for (const config of [{ ...env, NODE_ENV: 'production' }, { ...env, LOCAL_DEVELOPER_TOOLS: 'false' }]) {
    await request(createReceiver(tenants, 5000, localConfig(config).token)).get(path).set(headers).expect(404);
  }
  await request(receiver).get(path).expect(401);
  await request(receiver).get(path).set('X-Demo-Token', 'wrong').expect(401);
  await request(receiver).get('/demo/other/mode').set(headers).expect(404);
  await setMode('unknown').expect(400);
  await setMode('timeout').expect(200);
  await request(receiver).get(path).set(headers).expect(200, { mode: 'failure' });
});

it('checks raw bytes, freshness, signature, event identity and workspace before acceptance', async () => {
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ workspaceId: workspace.id, eventId: 'evt' }, null, 2);
  function post({ raw = body, time = now, event = 'evt', secret = workspace.webhookSecret,
    path = 'hospital', signed = body } = {}) {
    const signature = createHmac('sha256', secret).update(time + '.' + signed).digest('hex');
    return request(receiver).post('/webhooks/' + path).type('json')
      .set('X-Webhook-Event-Id', event).set('X-Webhook-Timestamp', String(time))
      .set('X-Webhook-Signature', 'sha256=' + signature).send(raw);
  }
  await request(receiver).post('/webhooks/hospital').send({}).expect(401);
  await post({ raw: body + ' ' }).expect(401);
  await post({ secret: 'wrong' }).expect(401);
  await post({ time: now - 301 }).expect(401);
  await post({ time: now + 600 }).expect(401);
  await post({ event: 'another' }).expect(400);
  await post({ path: 'bank' }).expect(401);
  await post({ path: 'bank', secret: tenants.get('bank').secret }).expect(400);
  await post({ raw: 'x'.repeat(65537) }).expect(413);
  expect((await events()).some(row => row.status === 200)).toBe(false);
  await post().expect(200);
  expect((await events())[0]).toMatchObject({ signatureValid: true, duplicate: false });
  await setMode('failure').expect(200);
  expect((await events())[0].mode).toBe('success');
});

async function enqueue(context) {
  const server = receiver.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  await prisma.workspace.update({
    where: { id: workspace.id },
    data: { webhookUrl: 'http://127.0.0.1:' + server.address().port + '/webhooks/hospital' }
  });
  await request(app).post('/api/webhooks/provider').set('X-Provider-Key', workspace.providerKey)
    .send(createCallPayload()).expect(201);
  return currentJob();
}

function currentJob() {
  return prisma.webhookDelivery.findFirstOrThrow({ where: { workspaceId: workspace.id } });
}

async function retry(job) {
  await prisma.webhookDelivery.update({
    where: { id: job.id }, data: { nextAttemptAt: new Date(0) }
  });
  await runWorkerTick();
  expect(await currentJob()).toMatchObject({ attempts: 2, status: 'DELIVERED', lastError: null });
}

it('times out over HTTP and retries successfully after recovery', async (context) => {
  const job = await enqueue(context);
  await setMode('timeout').expect(200);
  await runWorkerTick();
  expect(await currentJob()).toMatchObject({ status: 'RETRYING', lastError: 'Webhook request timed out' });
  await setMode('success').expect(200);
  await retry(job);
  expect((await events())[0]).toMatchObject({ duplicate: false, status: 200 });
});

it('deduplicates remote success when a worker crashes before recording it', async (context) => {
  const job = await enqueue(context);
  expect((await sendWebhook(await claimJob(job))).success).toBe(true);
  await prisma.webhookDelivery.update({
    where: { id: job.id }, data: { lockedUntil: new Date(0) }
  });
  await recoverExpiredJobs();
  await retry(job);
  expect((await events()).map(row => row.duplicate)).toEqual([true, false]);
});

it('replays a failed delivery against the recovered HTTP receiver', async (context) => {
  const job = await enqueue(context);
  await prisma.webhookDelivery.update({ where: { id: job.id }, data: { maxAttempts: 1 } });
  await setMode('failure').expect(200);
  await runWorkerTick();
  expect(await currentJob()).toMatchObject({ status: 'DEAD_LETTER', lastError: 'HTTP 500' });
  await setMode('success').expect(200);
  await request(app).post('/api/webhook-deliveries/' + job.id + '/replay')
    .set('X-API-Key', workspace.apiKey).expect(202);
  await runWorkerTick();
  expect(await currentJob()).toMatchObject({
    status: 'DELIVERED', replayCount: 1, attempts: 1, eventId: job.eventId, payload: job.payload
  });
  expect((await events()).map(row => [row.status, row.duplicate])).toEqual([[200, false], [500, false]]);
});
