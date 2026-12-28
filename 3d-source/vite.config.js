import { defineConfig } from 'vite';
export default defineConfig({ base: '/', build: { outDir: 'dist', emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 3000, rollupOptions: { input: '3d.html' } } });
