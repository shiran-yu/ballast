import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  publicDir: '../public',
  base: './',
  plugins: [react()],
  define: { global: 'globalThis' },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022' },
});
