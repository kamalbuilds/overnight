import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  server: { fs: { allow: ['..'] } },
  plugins: [react()],
  base: './',
  build: { chunkSizeWarningLimit: 1500 },
});
