import { validToken } from './src/data/mapillary/token';
import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Supports both root domains and GitHub Pages subpaths (e.g. /repo-name/) automatically
const rawBase = process.env.VITE_BASE_PATH?.trim();
const base = rawBase ? `${rawBase.replace(/\/+$/, '')}/` : './';

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'check-public-token',
      config(_, { mode }) {
        const token = loadEnv(mode, process.cwd()).VITE_MAPILLARY_TOKEN?.trim();
        if (token && !validToken(token))
          throw new Error('VITE_MAPILLARY_TOKEN must be a public Mapillary client token.');
      },
    },
    {
      name: 'bundle-draco-decoder',
      apply: 'build',
      generateBundle() {
        for (const name of ['draco_decoder.wasm', 'draco_wasm_wrapper.js', 'draco_decoder.js']) {
          this.emitFile({
            type: 'asset',
            fileName: 'draco/' + name,
            source: readFileSync('node_modules/three/examples/jsm/libs/draco/gltf/' + name),
          });
        }
      },
    },
  ],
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
