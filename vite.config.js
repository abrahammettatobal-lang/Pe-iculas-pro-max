import { defineConfig } from 'vite';

export default defineConfig({
  appType: 'spa',
  base: './',
  server: {
    host: true,
    proxy: {
      // Solo /api/* del backend — no interceptar archivos como api-config.js
      '^/api/': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true
      }
    }
  },
  preview: {
    host: true,
    proxy: {
      '^/api/': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true
      }
    }
  }
});
