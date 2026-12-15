import { Buffer } from 'node:buffer'
import process from 'node:process'
import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const actions = /^\/developer\/(authorize|send|receiver|mode|probe)$/

function proxy(target, origin, password) {
  const routes = { '/api/workspaces': { target, changeOrigin: false }, '/api': target, '/health': target }
  if (new URL(target).hostname !== '127.0.0.1') return routes
  if (!password) return { ...routes, '/developer/': target }
  const authorization = 'Basic ' + Buffer.from('developer:' + password).toString('base64')
  routes['/developer/'] = {
    target, changeOrigin: false,
    configure(server) {
      server.on('proxyReq', (outgoing, req) => {
        // Only the loopback development server supplies the operator credential.
        if (req.socket.remoteAddress === '127.0.0.1' && req.method === 'POST' &&
            req.headers.origin === origin && req.headers.host === new URL(origin).host &&
            req.headers['x-api-key'] && !req.headers.authorization && actions.test(req.url)) {
          outgoing.setHeader('Authorization', authorization)
        }
      })
    },
  }
  return routes
}

// Standalone Vite uses the same private settings as the unified launcher.
function localPassword() {
  const path = new URL('../backend/.env', import.meta.url)
  const env = { ...(existsSync(path) && parseEnv(readFileSync(path, 'utf8'))), ...process.env }
  if (env.NODE_ENV === 'development') return env.LOCAL_DEVELOPER_PASSWORD
}

export function serverConfig(target, origin, password) {
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1', port: Number(new URL(origin).port), strictPort: true,
      proxy: proxy(target, origin, password),
    },
  }
}

export default defineConfig(({ command, mode, isPreview }) =>
  serverConfig('http://127.0.0.1:3000', 'http://127.0.0.1:5173',
    command === 'serve' && mode === 'development' && !isPreview && localPassword()))
