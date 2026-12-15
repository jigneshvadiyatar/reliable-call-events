import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { parseEnv } from 'node:util'

async function ports() {
  const sockets = []
  try {
    for (let i = 0; i < 3; i++) {
      const socket = createServer().listen(0, '127.0.0.1')
      await once(socket, 'listening')
      sockets.push(socket)
    }
    const [web, api, receiver] = sockets.map(server => server.address().port)
    return { web, api, receiver }
  } finally {
    await Promise.all(sockets.map(socket => new Promise(resolve => socket.close(resolve))))
  }
}

export async function browserFixture() {
  // No fallback to an inherited development URL. Validate before importing Prisma.
  const env = parseEnv(readFileSync(new URL('../.env.test', import.meta.url), 'utf8').trim())
  if (env.NODE_ENV !== 'test' || !env.DATABASE_URL) throw new Error('Missing .env.test configuration')
  Object.assign(process.env, env)
  const { requireLocalDatabase, stackConfig } = await import('../src/config/local.js')
  requireLocalDatabase(env.DATABASE_URL, 'reliable_call_events_test')
  const { default: prisma } = await import('../src/config/database.js')
  const { createWorkspace } = await import('./helpers.js')
  const { startStack } = await import('../../dev.mjs')
  try {
    const [db] = await prisma.$queryRaw`SELECT current_database() AS name`
    if (db.name !== 'reliable_call_events_test') throw new Error('Wrong browser test database')
    const a = await createWorkspace('Browser hospital')
    const b = await createWorkspace('Browser bank')
    const regular = await createWorkspace('Customer only')
    const operator = randomBytes(32).toString('hex')
    const config = stackConfig({
      NODE_ENV: 'development', LOCAL_OPERATOR_KEY: operator,
      HOSPITAL_WORKSPACE_ID: a.id, HOSPITAL_PROVIDER_KEY: a.providerKey,
      BANK_WORKSPACE_ID: b.id, BANK_PROVIDER_KEY: b.providerKey,
    }, await ports())
    for (const { id, webhookUrl } of config.tenants.values()) {
      await prisma.workspace.update({ where: { id }, data: { webhookUrl } })
    }
    let shutdown = await startStack(config)
    async function restart() {
      await shutdown()
      shutdown = await startStack(config)
    }
    return { stop: () => shutdown(), restart, operator, base: config.origin, a: a.apiKey, b: b.apiKey, regular: regular.apiKey }
  } catch (error) {
    await prisma.$disconnect()
    throw error
  }
}
