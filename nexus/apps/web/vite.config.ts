import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const api = process.env.NEXUS_API ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    // Discord tunnels (cloudflared etc.) present a different Host header.
    allowedHosts: true,
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/ws': { target: api.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: { react: ['react', 'react-dom'], hls: ['hls.js'] },
      },
    },
  },
});
