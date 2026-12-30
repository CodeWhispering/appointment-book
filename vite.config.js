import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Em desenvolvimento e no preview, /api vai para a API (porta 3040).
const proxy = { '/api': { target: 'http://127.0.0.1:3040', changeOrigin: false } };

export default defineConfig({
  server: { proxy },
  preview: { proxy },
  build: { rollupOptions: { input: { painel: resolve(import.meta.dirname, 'index.html'), agendar: resolve(import.meta.dirname, 'agendar.html') } } },
});
