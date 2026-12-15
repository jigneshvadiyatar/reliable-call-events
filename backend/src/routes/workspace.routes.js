import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { z } from 'zod'
import prisma from '../config/database.js'
import { localDestination, localRequest } from '../config/local.js'
import { authenticateCustomer } from '../middlewares/auth.js'
import { generateApiKey, hashApiKey } from '../utils/crypto.js'
import { insertWorkspace, withCredentials } from '../services/workspace.service.js'

const creation = z.strictObject({
  name: z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u),
  preview: z.strictObject({ id: z.uuid(), proof: z.string().length(64) }).optional(),
})

export function workspaceRouter(config) {
  const router = express.Router()
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  router.get('/:id', authenticateCustomer, async (req, res) => {
    if (req.params.id !== req.workspaceId) return res.sendStatus(404)
    const tenant = localDestination(config, req.workspaceId)
    const row = await prisma.workspace.findUniqueOrThrow({
      where: { id: req.workspaceId }, select: { webhookUrl: true, providerKeyHash: true }
    })
    const provider = req.get('X-Provider-Key') || tenant.providerKey
    res.json({ data: {
      ...req.workspace,
      webhookUrl: row.webhookUrl === tenant.webhookUrl ? row.webhookUrl : null,
      providerReady: Boolean(provider && hashApiKey(provider) === row.providerKeyHash),
    } })
  })

  if (!config.enabled || process.env.NODE_ENV === 'production') return router
  const proof = id => createHmac('sha256', config.password).update('workspace:' + id).digest('hex')
  let windowStart = Date.now(), count = 0
  router.use((req, res, next) => {
    if (!localRequest(config.origin, req)) return res.sendStatus(403)
    if (Date.now() - windowStart >= 60000) {
      count = 0
      windowStart = Date.now()
    }
    if (++count > 60) return res.sendStatus(429)
    next()
  }, express.json({ limit: '2kb', inflate: false }))

  // Bind the read-only preview to a server-generated UUID. Never accept a URL.
  router.post('/preview', (req, res) => {
    const id = randomUUID()
    res.json({ data: { id, proof: proof(id), webhookUrl: localDestination(config, id).webhookUrl } })
  })

  const env = { LOCAL_OPERATOR_KEY: config.operatorKey, LOCAL_DEVELOPER_PASSWORD: config.developerPassword }
  async function operator(req, res, next) {
    const key = config.operatorKey
    if (!/^[!-~]{32,128}$/.test(key || '') || key === config.developerPassword ||
        [...config.tenants.values()].some(tenant => tenant.providerKey === key)) {
      return res.status(503).json({ message: 'Set a separate random LOCAL_OPERATOR_KEY in backend/.env and restart the stack.' })
    }
    const actual = Buffer.from(req.get('X-Operator-Key') || '')
    if (actual.length !== key.length || !timingSafeEqual(actual, Buffer.from(key))) {
      return res.status(401).json({ message: 'Check your local operator key.' })
    }
    next()
  }

  router.post('/', operator, async (req, res) => {
    const input = creation.safeParse(req.body)
    if (!input.success) return res.status(400).json({ message: 'Enter a workspace name of 1–100 characters. The server assigns the destination.' })
    const { name, preview } = input.data
    if (preview && proof(preview.id) !== preview.proof) return res.status(400).json({ message: 'Reopen the form for a fresh receiver URL.' })
    const id = preview?.id ?? randomUUID()
    const { webhookUrl } = localDestination(config, id)
    const customerKey = generateApiKey(), providerKey = generateApiKey(), webhookSecret = generateApiKey()
    const workspace = await withCredentials(env, (tx, reserve) => insertWorkspace(tx, {
      id, name, webhookUrl, apiKeyHash: reserve(customerKey), providerKeyHash: reserve(providerKey)
    }, webhookSecret))
    res.status(201).json({ data: { ...workspace, customerKey, providerKey, webhookSecret } })
  })

  for (const kind of ['customer', 'provider']) {
    router.post('/:id/rotate-' + kind + '-key', (req, res, next) => {
      // Recovery is explicit and never falls back from a failed customer login.
      if (kind === 'customer' && !req.get('X-API-Key') && req.get('X-Operator-Key')) return operator(req, res, next)
      return authenticateCustomer(req, res, next)
    }, async (req, res) => {
      const { id } = req.params
      if (!z.uuid().safeParse(id).success || (req.workspaceId && req.workspaceId !== id)) return res.sendStatus(404)
      const key = generateApiKey()
      const field = kind === 'customer' ? 'apiKeyHash' : 'providerKeyHash'
      const changed = await withCredentials(env, (tx, reserve) => tx.workspace.updateMany({
        where: { id, ...(req.workspaceId && { apiKeyHash: hashApiKey(req.get('X-API-Key')) }) },
        data: { [field]: reserve(key) }
      }))
      if (!changed.count) return res.sendStatus(404)
      res.json({ data: { id, [kind + 'Key']: key } })
    })
  }

  router.use((error, req, res, next) => {
    if (error.code === 'P2002') return res.status(409).json({ message: 'Workspace or credential already exists. Reopen the form.' })
    if (error.status === 400 || error.status === 413) return res.status(error.status).json({ message: 'Invalid request body.' })
    res.status(500).json({ message: 'Workspace operation failed. Check database availability and credential separation.' })
  })
  return router
}
