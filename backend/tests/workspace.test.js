import express from 'express'
import request from 'supertest'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { workspaceRouter } from '../src/routes/workspace.routes.js'
import { stackConfig } from '../src/config/local.js'
import { generateApiKey, hashApiKey } from '../src/utils/crypto.js'
import { withCredentials, insertWorkspace } from '../src/services/workspace.service.js'
import prisma from '../src/config/database.js'
import app from '../src/app.js'
import { clearTestData, createCallPayload, createWorkspace } from './helpers.js'

const operator = generateApiKey()
const config = stackConfig({ NODE_ENV: 'development', LOCAL_OPERATOR_KEY: operator })
function service(settings = config) {
  return express().use('/api/workspaces', workspaceRouter(settings)).use(app)
}
const server = service()
const post = (path = '', target = server) => request(target).post('/api/workspaces' + path)
  .set('Host', new URL(config.origin).host).set('Origin', config.origin)
const provision = body => post().set('X-Operator-Key', operator).send(body)
const rotate = (id, kind, key) => post('/' + id + '/rotate-' + kind + '-key').set('X-API-Key', key).send({})
const send = (key, body = createCallPayload()) => request(server).post('/api/webhooks/provider')
  .set('X-Provider-Key', key).send(body)
beforeEach(clearTestData)
afterAll(async () => { await clearTestData(); await prisma.$disconnect() })

it('requires operator proof, a trusted origin and a local server for provisioning', async () => {
  await post().send({ name: 'Denied' }).expect(401)
  await post().set('X-Operator-Key', 'wrong').send({ name: 'Denied' }).expect(401)
  await post().set('X-Operator-Key', operator).set('Origin', 'http://invalid.local').send({}).expect(403)
  const production = service(stackConfig({ NODE_ENV: 'production', LOCAL_OPERATOR_KEY: operator }))
  await post('', production).set('X-Operator-Key', operator).send({ name: 'Denied' }).expect(404)
  await post('/any/rotate-customer-key', production).set('X-Operator-Key', operator).send({}).expect(404)
  expect(await prisma.workspace.count()).toBe(0)
})

it('rejects invalid names, custom destinations and forged previews', async () => {
  for (const input of [{}, { name: '  ' }, { name: 'x'.repeat(101) }, { name: 'Name', webhookUrl: 'https://example.invalid' }]) {
    await provision(input).expect(400)
  }
  const { id } = (await post('/preview').send({}).expect(200)).body.data
  await provision({ name: 'Name', preview: { id, proof: 'a'.repeat(64) } }).expect(400)
  expect(await prisma.workspaceUsage.count()).toBe(0)
})

it('creates independent credentials, a stable URL and zero usage without exposing hashes', async () => {
  const { id, proof, webhookUrl } = (await post('/preview').send({}).expect(200)).body.data
  const input = { name: '  Clinic  ', preview: { id, proof } }
  const result = await provision(input).expect(201).expect('Cache-Control', 'no-store')
  const { customerKey, providerKey, webhookSecret } = result.body.data
  expect(result.body.data.name).toBe('Clinic')
  expect(result.body.data.webhookUrl).toBe(config.receiver + '/webhooks/' + id)
  expect(result.body.data.webhookUrl).toBe(webhookUrl)
  expect(new Set([customerKey, providerKey, webhookSecret]).size).toBe(3)
  expect(result.body.data.apiKeyHash).toBeUndefined()
  const row = await prisma.workspace.findUniqueOrThrow({ where: { id }, include: { usage: true } })
  expect(row.apiKeyHash === hashApiKey(customerKey) && row.providerKeyHash === hashApiKey(providerKey)).toBe(true)
  expect(row.usage.totalCalls).toBe(0)
  expect(row.usage.totalDurationSeconds).toBe(0n)
  await provision(input).expect(409)
  expect(await prisma.workspace.count()).toBe(1)
  const details = await request(server).get('/api/workspaces/' + id).set('X-API-Key', customerKey).expect(200)
  expect(Object.keys(details.body.data).sort()).toEqual(['id', 'name', 'providerReady', 'webhookUrl'])
})

it('rolls back workspace and usage and detects swapped credential collisions', async () => {
  const existing = await createWorkspace('Original')
  await expect(withCredentials({}, (tx, reserve) => reserve(existing.providerKey))).rejects.toThrow(/credential/)
  await expect(withCredentials({}, async (tx, reserve) => {
    await insertWorkspace(tx, { name: 'Rollback', webhookUrl: config.receiver,
      apiKeyHash: reserve(generateApiKey()), providerKeyHash: reserve(generateApiKey()) })
    throw new Error('rollback')
  })).rejects.toThrow('rollback')
  expect(await prisma.workspace.count()).toBe(1)
  expect(await prisma.workspaceUsage.count()).toBe(1)
})

it('rotates credentials only for their owner and preserves existing calls and deliveries', async () => {
  const { id, providerKey, customerKey } = (await provision({ name: 'Test' })).body.data
  const other = await createWorkspace('Other')
  for (const kind of ['provider', 'customer']) {
    await rotate(id, kind, other.apiKey).expect(404)
    await rotate(id, kind, providerKey).expect(401)
    await post('/' + id + '/rotate-' + kind + '-key').send({}).expect(401)
  }
  const copies = await Promise.all(Array.from({ length: 5 }, () => send(providerKey)))
  expect(copies.map(r => r.status).sort()).toEqual([200, 200, 200, 200, 201])
  const job = await prisma.webhookDelivery.findFirstOrThrow()
  const next = (await rotate(id, 'customer', customerKey).expect(200)).body.data.customerKey
  await rotate(id, 'provider', customerKey).expect(401)
  const replacement = (await rotate(id, 'provider', next).expect(200)).body.data.providerKey
  await send(providerKey).expect(401)
  await send(replacement).expect(200)
  expect(await prisma.webhookDelivery.findMany()).toEqual([job])
  expect(await prisma.call.count()).toBe(1)
  const usage = await request(server).get('/api/usage').set('X-API-Key', next).expect(200)
  expect(usage.body.data.totalCalls).toBe(1)
  expect(String(usage.body.data.totalDurationSeconds)).toBe('120')
})

it('requires independent operator authorization for lost-key recovery', async () => {
  const { id, customerKey } = (await provision({ name: 'Recovery' })).body.data
  const path = '/' + id + '/rotate-customer-key'
  await post(path).set('X-Operator-Key', customerKey).send({}).expect(401)
  await post(path).set('X-Operator-Key', operator).set('X-API-Key', 'wrong').send({}).expect(401)
  const result = await post(path).set('X-Operator-Key', operator).send({}).expect(200)
  await request(server).get('/api/usage').set('X-API-Key', customerKey).expect(401)
  await request(server).get('/api/usage').set('X-API-Key', result.body.data.customerKey).expect(200)
})

it('rejects malformed operator recovery IDs before starting a credential transaction', async () => {
  const transaction = vi.spyOn(prisma, '$transaction')
  try {
    for (const id of ['not-a-uuid', '11111111-1111-4111-8111-11111111111z']) {
      await post('/' + id + '/rotate-customer-key').set('X-Operator-Key', operator).send({}).expect(404)
    }
    expect(transaction).not.toHaveBeenCalled()
  } finally {
    transaction.mockRestore()
  }
})
