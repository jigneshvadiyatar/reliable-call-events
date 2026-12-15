import { once } from 'node:events'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

export async function startStack(config) {
  const { startServer } = await import('./backend/src/server.js')
  const { startWorker } = await import('./backend/src/worker.js')
  const { startReceiver } = await import('./backend/scripts/mock-receiver.js')
  const { startFrontend } = await import('./frontend/dev.mjs')
  const { default: prisma } = await import('./backend/src/config/database.js')
  const close = []
  async function stop() {
    for (const shutdown of close.splice(0).reverse()) await shutdown()
    await prisma.$disconnect()
  }
  try {
    for (const address of [config.api, config.receiver, config.origin]) {
      const { port, hostname } = new URL(address)
      const check = createServer().listen(Number(port), hostname)
      try { await once(check, 'listening') }
      catch { throw new Error('Port ' + port + ' is occupied. Stop its owner before starting the stack.') }
      await new Promise(resolve => check.close(resolve))
    }
    const api = await startServer(config)
    close.push(() => new Promise(resolve => api.close(resolve)))
    const receiver = await startReceiver(config)
    close.push(() => new Promise(resolve => receiver.close(resolve)))
    const vite = await startFrontend(config)
    close.push(() => vite.close())
    close.push(await startWorker(config))
    console.log('Open ' + config.origin + ' and enter your customer API key.')
    return stop
  } catch (error) {
    await stop()
    throw error
  }
}

if (import.meta.main) {
  try {
    process.chdir(fileURLToPath(new URL('./backend/', import.meta.url)))
    process.loadEnvFile('.env')
    if (process.env.NODE_ENV !== 'development') throw new Error('Set NODE_ENV=development in backend/.env')
    const { stackConfig, requireLocalDatabase } = await import('./backend/src/config/local.js')
    requireLocalDatabase(process.env.DATABASE_URL)
    const stop = await startStack(stackConfig())
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  } catch (error) {
    console.error(error.message.startsWith('Port ') ? error.message :
      'Startup failed. Check backend/.env, local PostgreSQL, dependencies and worker conflicts.', error.code || '')
    process.exitCode = 1
  }
}
