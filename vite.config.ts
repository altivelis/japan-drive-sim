import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Supports both root domains and GitHub Pages subpaths (e.g. /repo-name/) automatically
const rawBase = process.env.VITE_BASE_PATH?.trim();
const base = rawBase
  ? `${rawBase.replace(/\/+$/, '')}/`
  : './';

export default defineConfig({
  base,
  plugins: [react(), tailwindcss()],
  worker: {
    format: 'es',
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          maplibre: ['maplibre-gl'],
        },
      },
    },
  },
  server: {
    port: 5173,
    host: true,
  },
});
