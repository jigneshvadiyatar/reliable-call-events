import { randomUUID, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { z } from 'zod'
import { localDestination, localRequest } from '../config/local.js'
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
    if (!localRequest(origin, req)) return res.sendStatus(403)
    if (Date.now() - windowStart > 60000) {
      requests = 0
      windowStart = Date.now()
    }
    if (++requests > 240 || inFlight >= 12) return res.sendStatus(429)
    next()
  }, authenticateCustomer)

  // Verify the local proxy credential independently of the customer key.
  router.post('/:action', express.json({ limit: '8kb', inflate: false }), async (req, res) => {
    const tenant = localDestination(config, req.workspaceId)
    if (!tenants.has(req.workspaceId)) {
      const mapped = await prisma.workspace.findFirst({
        where: { id: req.workspaceId, webhookUrl: tenant.webhookUrl }, select: { id: true }
      })
      if (!mapped) return req.params.action === 'available' ? res.json({ available: false }) :
        res.status(404).json({ message: 'No receiver mapping for this workspace. Check its local webhook destination.' })
    }
    const { action } = req.params
    if (action === 'available') return res.json({ available: true })
    const provided = Buffer.from(req.get('Authorization') || '')
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected) ||
        req.get('X-API-Key') === password) {
      return res.status(401).json({ message: 'Local proxy authentication failed. Restart the stack with npm run dev from the repository root.' })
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
      if (!local) return res.status(409).json({
        message: 'Workspace destination mismatch. Check the workspace mapping and expected local URL ' + tenant.webhookUrl
      })
      if (action === 'send') {
        const providerKey = req.get('X-Provider-Key') || tenant.providerKey
        if (!providerKey || hashApiKey(providerKey) !== workspace.providerKeyHash) {
          return res.status(503).json({ message: 'Enter the current provider key in Event Simulator or rotate it in Workspace Settings.' })
        }
        return res.json(await ingest(api, { ...tenant, providerKey }, input.data))
      }
      if (action === 'probe') return res.json(await probe(tenant, workspace.webhookSecret, input.data.kind))

      async function control(resource, body) {
        const response = await fetch(receiver + '/controls/' + tenant.path + '/' + resource, {
          method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(4000), redirect: 'error',
          headers: { 'X-Receiver-Token': token, 'Content-Type': 'application/json' },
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
    if ([400, 413].includes(error.status)) return res.status(error.status).json({ message: 'Invalid or oversized request.' })
    const message = req.path === '/send'
      ? 'Provider API did not confirm the request. Check call history before retrying.'
      : 'Cannot reach the local receiver. Start the stack with npm run dev and check the workspace mapping.'
    res.status(502).json({ message })
  })
  return router
}
