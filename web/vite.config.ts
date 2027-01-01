import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// Four pages: `/` (create / join a room), `/tv` (Three.js cinematic display), `/play` (phone cockpit), `/studio` (animation studio, dev only).
// kaiju-server serves the built `dist/`; `npm run dev` proxies the API + WebSocket to it instead.
export default defineConfig({
  plugins: [preact()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
    rollupOptions: { input: { index: 'index.html', tv: 'tv.html', play: 'play.html', studio: 'studio.html' } },
  },
  server: {
    host: true,
    proxy: {
      '/api': 'http://localhost:8080',
      '/dev': 'http://localhost:8080',
      '/ws': { target: 'ws://localhost:8080', ws: true },
    },
  },
});
