import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  resolve: {
    // The GUI is built from the shared package's source, so it never bundles a stale build of it.
    alias: {
      '@zephyr/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // In development Vite serves the GUI and hands every API call, and the sign-in routes, to the service.
    proxy: { '/api': 'http://127.0.0.1:8787', '/auth': 'http://127.0.0.1:8787' },
  },
});
