import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { createServer, defineConfig, type Plugin, type ViteDevServer } from 'vite'
import tailwindcss from '@tailwindcss/vite'

// `npm run dev` also starts the sandbox site on port 5174, where Python runs (vite.sandbox.config.ts)
function sandboxDevServer(): Plugin {
  let sandbox: ViteDevServer | undefined
  return {
    name: 'sandbox-dev-server',
    apply: 'serve',
    async configureServer(server) {
      try {
        sandbox = await createServer({ configFile: fileURLToPath(new URL('./vite.sandbox.config.ts', import.meta.url)) })
        await sandbox.listen()
        server.config.logger.info(`  ➜  Sandbox: ${sandbox.resolvedUrls?.local[0] ?? 'http://localhost:5174/'}`)
      } catch (error) {
        server.config.logger.warn(`The sandbox site didn't start, so Python won't run: ${(error as Error).message}`)
      }
      server.httpServer?.on('close', () => void sandbox?.close())
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    sandboxDevServer(),
  ],
})
