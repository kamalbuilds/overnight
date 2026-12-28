import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  server: { fs: { allow: ['..'] } },
  plugins: [react()],
  // GitHub Pages serves the mirror from a folder
  base: process.env.BASE_PATH ?? '/',
  // both load their wasm and workers by a path relative to their own files
  optimizeDeps: { exclude: ['@aztec/bb.js', '@noir-lang/noir_js', '@noir-lang/acvm_js', '@noir-lang/noirc_abi'] },
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 1500, target: 'esnext' },
});
