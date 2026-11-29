import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  // SHOP_PORT and PORT (the API's) let a second copy run next to the first.
  // The proxy keeps the page's Host, so the API's same-site check (allowedOrigins) sees the page's own origin.
  server: { port: Number(process.env.SHOP_PORT ?? 5174), strictPort: true, proxy: { '/api': { target: `http://localhost:${process.env.PORT ?? 8788}`, changeOrigin: false } } },
})
