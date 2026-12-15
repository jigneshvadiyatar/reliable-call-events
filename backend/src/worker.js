import 'dotenv/config'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import prisma from './config/database.js'
import { workerConfig } from './config/worker.js'
import { localConfig, requireLocalDatabase } from './config/local.js'
import { runWorkerTick } from './workers/webhook.worker.js'

// One local worker per database. The OS releases the pipe when the process exits.
export async function startWorker(config = localConfig()) {
  const local = process.env.NODE_ENV !== 'production'
  if (local) requireLocalDatabase(process.env.DATABASE_URL,
    process.env.NODE_ENV === 'test' ? 'reliable_call_events_test' : 'reliable_call_events')
  await prisma.$connect()
  const lock = createServer(socket => socket.destroy())
  const name = 'reliable-call-events-' + (process.env.NODE_ENV === 'test' ? 'test' : 'dev')
  if (local) {
    lock.listen(process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(), name + '.sock'))
    await once(lock, 'listening')
  }
  let timer, running, stopping = false
  function poll() {
    running = runWorkerTick(local ? config.tenants : undefined)
      .catch(error => console.error('Worker cycle failed', error.code || error.name))
      .finally(() => {
        if (!stopping) timer = setTimeout(poll, workerConfig.pollInterval)
      })
  }
  console.log('Webhook worker started' + (local ? ' · local receiver destinations only' : ''))
  poll()
  return async () => {
    stopping = true
    clearTimeout(timer)
    await running
    if (lock.listening) await new Promise(resolve => lock.close(resolve))
  }
}

if (import.meta.main) {
  startWorker().then(stop => {
    async function shutdown() {
      await stop()
      await prisma.$disconnect()
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  }).catch(async error => {
    console.error('Worker startup failed. Check configuration and existing worker.', error.code || error.name)
    await prisma.$disconnect()
    process.exitCode = 1
  })
}
