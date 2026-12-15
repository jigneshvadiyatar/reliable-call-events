import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'
import { proxy } from './vite.config.js'

export async function startFrontend(config) {
  const vite = await createServer({
    root: fileURLToPath(new URL('.', import.meta.url)),
    server: { port: Number(new URL(config.origin).port), proxy: proxy(config.api) },
  })
  try {
    await vite.listen()
    return vite
  } catch (error) {
    await vite.close()
    throw error
  }
}
