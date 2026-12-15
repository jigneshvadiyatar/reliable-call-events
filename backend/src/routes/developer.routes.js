import { randomUUID, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { z } from 'zod'
import prisma from '../config/database.js'
import { authenticateCustomer } from '../middlewares/auth.js'
import { callCompletedSchema } from '../utils/validation.js'
import { generateWebhookSignature, hashApiKey } from '../utils/crypto.js'

const schemas = new Map([
  ['authorize', z.strictObject({})],
  ['send', z.strictObject(callCompletedSchema.shape).omit({ workspaceId: true })],
  ['mode', z.strictObject({ mode: z.enum(['success', 'failure', 'timeout']) })],
  ['probe', z.strictObject({ kind: z.enum(['valid', 'tampered', 'expired', 'duplicate']) })],
  ['receiver', z.strictObject({})],
])

async function ingest(api, tenant, event) {
  const response = await fetch(api + '/api/webhooks/provider', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json', 'X-Provider-Key': tenant.providerKey },
    body: JSON.stringify({ ...event, workspaceId: tenant.id }),
  })
  return { status: response.status, body: await response.json() }
}

async function probe(tenant, secret, kind) {
  const eventId = randomUUID()
  const timestamp = String(Math.floor(Date.now() / 1000) - (kind === 'expired' ? 600 : 0))
  const body = JSON.stringify({ workspaceId: tenant.id, eventId, eventType: 'local.probe' })
  const signature = generateWebhookSignature(body, secret, timestamp)
  const statuses = []
  for (let i = 0; i < (kind === 'duplicate' ? 2 : 1); i++) {
    const response = await fetch(tenant.webhookUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Event-Id': eventId,
        'X-Webhook-Timestamp': timestamp, 'X-Webhook-Signature': 'sha256=' + signature },
      body: kind === 'tampered' ? body + ' ' : body,
    })
    statuses.push(response.status)
    await response.body?.cancel()
  }
  return { eventId, statuses }
}

export function developerRouter(config) {
  const router = express.Router()
  const { origin, tenants, password, token, receiver, api } = config
  if (!config.enabled || process.env.NODE_ENV === 'production') return router
  const expected = Buffer.from('Basic ' + Buffer.from('developer:' + password).toString('base64'))
  let inFlight = 0
  let windowStart = Date.now()
  let requests = 0

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        req.get('Origin') !== origin || req.get('Host') !== new URL(origin).host) return res.sendStatus(403)
    if (Date.now() - windowStart > 60000) {
      requests = 0
      windowStart = Date.now()
    }
    if (++requests > 240 || inFlight >= 12) return res.sendStatus(429)
    next()
  }, authenticateCustomer)

  // Customer identity determines the only possible target. Browser-managed HTTP
  // authentication is an additional check on every privileged request.
  router.post('/:action', express.json({ limit: '8kb', inflate: false }), async (req, res) => {
    const tenant = tenants.get(req.workspaceId)
    if (!tenant?.designated) return req.params.action === 'available' ? res.json({ available: false }) : res.sendStatus(404)
    const { action } = req.params
    if (action === 'available') return res.json({ available: true })
    const provided = Buffer.from(req.get('Authorization') || '')
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected) ||
        req.get('X-API-Key') === password) {
      if (action === 'authorize') res.set('WWW-Authenticate', 'Basic realm="Local developer tools"')
      return res.sendStatus(401)
    }
    const schema = schemas.get(action)
    if (!schema) return res.sendStatus(404)
    const input = schema.safeParse(req.body)
    if (!input.success || (action === 'send' && !callCompletedSchema.safeParse(input.data).success)) {
      return res.status(400).json({ message: 'Invalid developer request' })
    }
    if (action === 'authorize') return res.json({ tenant: tenant.path })
    if (inFlight >= 12) return res.sendStatus(429)
    inFlight++
    try {
      const workspace = await prisma.workspace.findUniqueOrThrow({
        where: { id: req.workspaceId },
        select: { webhookUrl: true, webhookSecret: true, providerKeyHash: true },
      })
      const local = workspace.webhookUrl === tenant.webhookUrl
      if (action === 'send') {
        if (!local) return res.status(409).json({ message: 'Set the workspace destination to the local receiver before sending.' })
        if (!tenant.providerKey || hashApiKey(tenant.providerKey) !== workspace.providerKeyHash) {
          return res.status(503).json({ message: 'Configure the original provider key for this workspace in backend/.env.' })
        }
        return res.json(await ingest(api, tenant, input.data))
      }
      if (action === 'probe') return res.json(await probe(tenant, workspace.webhookSecret, input.data.kind))

      async function control(resource, body) {
        const response = await fetch(receiver + '/demo/' + tenant.path + '/' + resource, {
          method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(4000), redirect: 'error',
          headers: { 'X-Demo-Token': token, 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body),
        })
        if (!response.ok) throw new Error('Receiver unavailable')
        return response.json()
      }
      if (action === 'mode') return res.json(await control('mode', input.data))
      const [mode, events] = await Promise.all([control('mode'), control('events')])
      return res.json({ mode: mode.mode, events: events.data, local, address: tenant.webhookUrl })
    } finally {
      inFlight--
    }
  })
  router.use((error, req, res, next) => {
    res.status([400, 413].includes(error.status) ? error.status : 502).json({ message: 'Local developer request failed' })
  })
  return router
}
