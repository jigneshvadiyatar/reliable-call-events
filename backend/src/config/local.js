import 'dotenv/config'
import { createHmac } from 'node:crypto'
import { z } from 'zod'

export const host = '127.0.0.1'
export const seeds = {
  hospital: '11111111-1111-4111-8111-111111111111',
  bank: '22222222-2222-4222-8222-222222222222',
}

export function requireLocalDatabase(url, name = 'reliable_call_events') {
  const db = new URL(url)
  if (!['postgresql:', 'postgres:'].includes(db.protocol) ||
      ![host, 'localhost'].includes(db.hostname) || db.port !== '5542' ||
      db.pathname !== '/' + name || !['', '?schema=public'].includes(db.search) || db.hash) {
    throw new Error('Unexpected local database configuration')
  }
}

export function localConfig(env = process.env, ports = {}) {
  const password = env.LOCAL_DEVELOPER_PASSWORD || ''
  const enabled = env.NODE_ENV === 'development' && env.LOCAL_DEVELOPER_TOOLS === 'true'
  if (enabled && !/^[!-~]{20,128}$/.test(password)) {
    throw new Error('Set a separate local developer password of 20–128 printable ASCII characters')
  }
  const receiver = 'http://' + host + ':' + (ports.receiver ?? 4000)
  const tenants = new Map()
  for (const [path, fallback] of Object.entries(seeds)) {
    const prefix = path.toUpperCase()
    const configuredId = env[prefix + '_WORKSPACE_ID']
    const id = (configuredId || fallback).toLowerCase()
    if (!z.uuid().safeParse(id).success || tenants.has(id)) throw new Error('Invalid synthetic workspace ID')
    const providerKey = env[prefix + '_PROVIDER_KEY']
    if (enabled && providerKey === password) throw new Error('Use independent developer credentials')
    tenants.set(id, { id, path, providerKey, designated: Boolean(configuredId),
      webhookUrl: receiver + '/webhooks/' + path })
  }
  return {
    tenants, enabled, password, receiver,
    token: enabled ? createHmac('sha256', password).update('local-receiver-controls').digest('hex') : undefined,
    origin: 'http://' + host + ':' + (ports.web ?? 5173),
    api: 'http://' + host + ':' + (ports.api ?? 3000),
  }
}
