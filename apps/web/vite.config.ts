import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The dev server writes its actual port to <repo>/.dev-port (Windows reserves shifting port ranges).
const target = () => {
  try {
    return `http://127.0.0.1:${readFileSync(resolve(__dirname, '../../.dev-port'), 'utf8').trim()}`;
  } catch {
    return 'http://127.0.0.1:4317';
  }
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Built-in effect templates are shared with the renderer: the live preview imports them from seed/.
  resolve: {
    alias: { '@seed': resolve(__dirname, '../../seed/remotion/src'), remotion: resolve(__dirname, 'node_modules/remotion') },
    dedupe: ['react', 'react-dom', 'remotion'],
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: {
      '/api': { target: target(), router: target },
      '/health': { target: target(), router: target },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
