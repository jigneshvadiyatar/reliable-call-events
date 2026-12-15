import 'dotenv/config'
import { z } from 'zod'
import { once } from 'node:events'
import prisma from '../src/config/database.js'
import { workerConfig } from '../src/config/worker.js'
import { host, localConfig, localDestination, requireLocalDatabase } from '../src/config/local.js'
import { createReceiver } from './receiver.js'

export async function startReceiver(config = localConfig()) {
  if (process.env.NODE_ENV === 'development') requireLocalDatabase(process.env.DATABASE_URL)
  else if (process.env.NODE_ENV !== 'test') throw new Error('Local development only')
  const tenants = new Map()
  for (const { id, path, webhookUrl } of config.tenants.values()) {
    const row = await prisma.workspace.findUnique({
      where: { id }, select: { webhookSecret: true, webhookUrl: true },
    })
    if (!row) {
      console.warn(path, 'workspace missing. Check the configured ID.')
      continue
    }
    if (row.webhookUrl !== webhookUrl) console.warn(path, 'destination is not local. Delivery is paused for this workspace.')
    tenants.set(path, { id, secret: row.webhookSecret })
  }
  async function resolveTenant(id) {
    if (!z.uuid().safeParse(id).success || id !== id.toLowerCase() || config.tenants.has(id)) return
    const { webhookUrl } = localDestination(config, id)
    const row = await prisma.workspace.findFirst({ where: { id, webhookUrl }, select: { webhookSecret: true } })
    if (row) return { id, secret: row.webhookSecret }
  }
  const receiver = createReceiver(tenants, workerConfig.timeout, config.token, resolveTenant)
  const server = receiver.listen(Number(new URL(config.receiver).port), host)
  await once(server, 'listening')
  console.log('Local receiver listening at ' + config.receiver)
  return server
}

if (import.meta.main) {
  startReceiver().catch(error => {
    console.error('Receiver startup failed. Check local configuration and port.', error.code || error.name)
    process.exitCode = 1
  }).finally(() => prisma.$disconnect())
}
