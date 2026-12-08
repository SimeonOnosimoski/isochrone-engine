import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // MapLibre resolves its internal worker relative to its own ESM files; Vite's
  // dependency pre-bundling rewrites that URL and the worker fails to load.
  optimizeDeps: { exclude: ['maplibre-gl'] },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
