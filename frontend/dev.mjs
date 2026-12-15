import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'
import { serverConfig } from './vite.config.js'

export async function startFrontend(config) {
  const vite = await createServer({
    root: fileURLToPath(new URL('.', import.meta.url)),
    configFile: false,
    ...serverConfig(config.api, config.origin, config.enabled && config.password),
  })
  try {
    await vite.listen()
    return vite
  } catch (error) {
    await vite.close()
    throw error
  }
}
