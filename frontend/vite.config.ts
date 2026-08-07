import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// Dev proxy: the browser calls /iosense-api/*, Vite forwards to the real
// platform. Keeps the app frontend-only without CORS issues in dev.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const extraHosts =
    env.VITE_ALLOWED_HOSTS?.split(',')
      .map((h) => h.trim())
      .filter(Boolean) ?? []

  return {
    plugins: [react()],
    server: {
      host: true,
      // Leading dot allows the host and any subdomain (dev tunnel domain).
      allowedHosts: ['.iocompute.ai', 'localhost', ...extraHosts],
      proxy: {
        '/iosense-api': {
          target: 'https://connector.iosense.io/api',
          changeOrigin: true,
          rewrite: (path: string) => path.replace(/^\/iosense-api/, ''),
        },
      },
    },
  }
})
