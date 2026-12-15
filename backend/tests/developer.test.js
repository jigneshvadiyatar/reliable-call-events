import { randomBytes } from 'node:crypto'
import express from 'express'
import request from 'supertest'
import { expect, it, beforeEach, afterAll } from 'vitest'
import { developerRouter } from '../src/routes/developer.routes.js'
import { localConfig, stackConfig, seeds } from '../src/config/local.js'
import prisma from '../src/config/database.js'
import { getPendingJobs, runWorkerTick } from '../src/workers/webhook.worker.js'
import { createWorkspace, createCallPayload, clearTestData } from './helpers.js'
import app from '../src/app.js'

const password = randomBytes(32).toString('hex')
let customer, other, config
beforeEach(async () => {
  await clearTestData()
  customer = await createWorkspace('Test Hospital')
  other = await createWorkspace('Other')
  config = localConfig({ NODE_ENV: 'development',
    LOCAL_DEVELOPER_PASSWORD: password, HOSPITAL_WORKSPACE_ID: customer.id,
    HOSPITAL_PROVIDER_KEY: customer.providerKey })
})
afterAll(async () => {
  await clearTestData()
  await prisma.$disconnect()
})

function post(action = 'authorize', settings = config) {
  const service = express()
  service.use('/developer', developerRouter(settings))
  return request(service).post('/developer/' + action).set('Host', '127.0.0.1:5173')
    .set('Origin', config.origin).set('X-API-Key', customer.apiKey)
}

it('uses the seed IDs and a private per-launch credential without extra flags', async () => {
  const settings = stackConfig({ NODE_ENV: 'development' })
  expect(settings.enabled).toBe(true)
  expect(settings.tenants.get(seeds.hospital).webhookUrl).toBe('http://127.0.0.1:4000/webhooks/hospital')
  expect(settings.token === stackConfig({ NODE_ENV: 'development' }).token).toBe(false)
  expect(stackConfig({ NODE_ENV: 'production' }).enabled).toBe(false)
  await prisma.workspace.update({ where: { id: customer.id }, data: { id: seeds.hospital } })
  await post('authorize', settings).auth('developer', settings.password).send({}).expect(200, { tenant: 'hospital' })
})

it('requires a development environment, trusted origin and independent proxy and customer authentication', async () => {
  await post('authorize', localConfig({ NODE_ENV: 'production' })).send({}).expect(404)
  await post('authorize', localConfig({ NODE_ENV: 'development' })).send({}).expect(404)
  await post().set('Origin', 'http://invalid.local').auth('developer', password).send({}).expect(403)
  await post().set('Host', 'invalid').auth('developer', password).send({}).expect(403)
  const denied = await post().send({}).expect(401)
  expect(denied.headers['www-authenticate']).toBeUndefined()
  await post().set('X-API-Key', 'invalid').auth('developer', password).send({}).expect(401)
  await post().set('X-API-Key', other.apiKey).auth('developer', password).send({}).expect(404)
  for (const value of [customer.apiKey, customer.providerKey, config.token, 'wrong']) {
    await post().auth('developer', value).send({}).expect(401)
  }
  await post().auth('developer', password).send({}).expect(200, { tenant: 'hospital' })
})

it('rejects alternate targets, unknown operations, invalid controls, forged workspace IDs and oversized inputs', async () => {
  const send = (action, body) => post(action).auth('developer', password).send(body)
  await send('other/connect', {}).expect(404)
  await send('connect', {}).expect(404)
  await send('unknown', {}).expect(404)
  await send('probe', { kind: 'other' }).expect(400)
  await send('mode', { mode: 'success', url: 'https://example.invalid' }).expect(400)
  await send('mode', { mode: 'other' }).expect(400)
  await send('send', createCallPayload({ workspaceId: other.id })).expect(400)
  await send('send', { data: 'x'.repeat(8192) }).expect(413)
})

it('leaves unapproved outbox rows untouched and blocks simulation on incompatible destinations', async () => {
  await post('send').auth('developer', password).send(createCallPayload()).expect(409)
  await post('probe').auth('developer', password).send({ kind: 'valid' }).expect(409)
  await post('mode').auth('developer', password).send({ mode: 'success' }).expect(409)
  await post('receiver').auth('developer', password).send({}).expect(409)
  await request(app).post('/api/webhooks/provider').set('X-Provider-Key', customer.providerKey)
    .send(createCallPayload()).expect(201)
  expect(await getPendingJobs(config.tenants)).toHaveLength(0)
  await runWorkerTick(config.tenants)
  expect(await prisma.webhookDelivery.findFirstOrThrow()).toMatchObject({ status: 'PENDING', attempts: 0 })
  await prisma.workspace.update({ where: { id: customer.id }, data: { webhookUrl: config.tenants.get(customer.id).webhookUrl } })
  expect(await getPendingJobs(config.tenants)).toHaveLength(1)
  config.tenants.get(customer.id).providerKey = undefined
  await post('send').auth('developer', password).send(createCallPayload()).expect(503)
  expect(await prisma.call.count()).toBe(1)
})
