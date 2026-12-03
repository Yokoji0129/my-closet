import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { createApi } from './server/api.js'

const closetApi = {
  name: 'my-closet-api',
  configureServer(server) {
    server.middlewares.use('/api', createApi())
  },
  configurePreviewServer(server) {
    server.middlewares.use('/api', createApi())
  },
}

export default defineConfig({
  plugins: [tailwindcss(), closetApi],
  server: {
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/data/**', '**/server/**'],
    },
  },
})
