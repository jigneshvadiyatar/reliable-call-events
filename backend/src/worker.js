import 'dotenv/config'
import net from 'node:net'
import { lstat, unlink } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import prisma from './config/database.js'
import { workerConfig } from './config/worker.js'
import { localConfig, localDestination, requireLocalDatabase } from './config/local.js'
import { runWorkerTick } from './workers/webhook.worker.js'

// Windows releases named pipes on exit. Unix can leave a socket file after a crash.
async function removeStaleSocket(path, busy) {
  const before = await lstat(path, { bigint: true })
  if (!before.isSocket() || before.uid !== BigInt(process.getuid())) throw busy

  const probe = net.createConnection(path)
  try {
    await once(probe, 'connect', { signal: AbortSignal.timeout(1000) })
    throw busy
  } catch (error) {
    // A timeout, permission error or successful connection must leave the path alone.
    if (error.code !== 'ECONNREFUSED') throw error
  } finally {
    probe.destroy()
  }

  const current = await lstat(path, { bigint: true })
  if (!current.isSocket() || current.dev !== before.dev || current.ino !== before.ino) throw busy
  await unlink(path)
}

export async function acquireWorkerLock(name) {
  const lock = net.createServer(socket => socket.destroy())
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(), name + '.sock')
  async function bind() {
    lock.listen(path)
    await once(lock, 'listening')
  }
  if (process.platform === 'win32') {
    await bind()
    return lock
  }

  // Serialize probe, removal and bind across processes. The transaction ends at
  // startup, leaving the socket as the lifetime lock and no second file to recover.
  try {
    await prisma.$transaction(async tx => {
      const [guard] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtext(${name})::bigint) AS acquired`
      if (!guard.acquired) throw Object.assign(new Error('Worker starting'), { code: 'EADDRINUSE' })
      try {
        await bind()
      } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error
        try {
          await removeStaleSocket(path, error)
        } catch (probeError) {
          // A worker can finish shutting down between the bind and the probe.
          if (probeError.code !== 'ENOENT') throw probeError
        }
        await bind()
      }
    })
    return lock
  } catch (error) {
    if (lock.listening) lock.close()
    throw error
  }
}

export async function startWorker(config = localConfig()) {
  const local = process.env.NODE_ENV !== 'production'
  if (local) requireLocalDatabase(process.env.DATABASE_URL,
    process.env.NODE_ENV === 'test' ? 'reliable_call_events_test' : 'reliable_call_events')
  await prisma.$connect()
  const name = 'reliable-call-events-' + (process.env.NODE_ENV === 'test' ? 'test' : 'dev')
  const lock = local ? await acquireWorkerLock(name) : null
  let timer, running, stopping = false
  const known = new Map(config.tenants)
  async function cycle() {
    if (!local) return runWorkerTick()
    // Derive approved URLs from IDs only. Keep previously claimed leases recoverable.
    if (config.receiver) {
      const rows = await prisma.workspace.findMany({
        where: { deliveries: { some: { status: { in: ['PENDING', 'RETRYING', 'PROCESSING'] } } } },
        select: { id: true, webhookUrl: true }
      })
      for (const { id, webhookUrl } of rows) {
        const destination = localDestination(config, id)
        if (destination.webhookUrl === webhookUrl) known.set(id, destination)
      }
    }
    await runWorkerTick(known)
  }
  function poll() {
    running = cycle()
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
    if (lock?.listening) await new Promise(resolve => lock.close(resolve))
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
