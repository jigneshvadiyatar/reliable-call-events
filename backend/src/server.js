import 'dotenv/config'
import express from 'express'
import { once } from 'node:events'
import app from './app.js'
import prisma from './config/database.js'
import { host, localConfig, requireLocalDatabase } from './config/local.js'
import { workspaceRouter } from './routes/workspace.routes.js'
import { developerRouter } from './routes/developer.routes.js'

export async function startServer(config = localConfig()) {
  if (process.env.NODE_ENV === 'development') requireLocalDatabase(process.env.DATABASE_URL)
  await prisma.$connect()
  const service = express()
  if (config.enabled) service.use('/developer', developerRouter(config))
  service.post('/developer/available', (req, res) => res.json({ available: false }))
  if (!config.enabled && process.env.NODE_ENV === 'development') {
    service.post('/developer/:action', (req, res) => res.status(503).json({
      message: 'Start the stack with npm run dev from the repository root or configure LOCAL_DEVELOPER_PASSWORD for separate processes.'
    }))
  }
  service.use('/api/workspaces', workspaceRouter(config))
  service.use(app)
  const server = service.listen(Number(new URL(config.api).port), host)
  await once(server, 'listening')
  console.log('API listening at ' + config.api)
  return server
}

if (import.meta.main) {
  startServer().catch(async error => {
    console.error('API startup failed. Check backend/.env, database and port.', error.code || error.name)
    await prisma.$disconnect()
    process.exitCode = 1
  })
}
