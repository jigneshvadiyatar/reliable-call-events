import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export function proxy(target) {
  return { '/api': target, '/health': target, '/developer': { target, changeOrigin: false } }
}

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1', port: 5173, strictPort: true,
    proxy: proxy('http://127.0.0.1:3000'),
  },
})
