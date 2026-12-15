import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  // Chrome 85: el navegador de las Samsung TV de 2022.
  build: { outDir: '../dist/web', emptyOutDir: true, target: ['chrome85', 'safari14'] },
  server: { proxy: { '/api': 'http://localhost:4321' } },
});
