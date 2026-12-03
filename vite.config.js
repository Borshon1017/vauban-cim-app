import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { devEnvPlugin } from './tools/dev-env.mjs';

// devEnvPlugin only runs in `npm run dev` (apply: 'serve'): it lets the Settings dialog edit .env while developing.
// Two pages: the public app (index.html) and the admin page (admin.html, not linked from the app).
export default defineConfig({
  plugins: [devEnvPlugin()],
  build: {
    rollupOptions: {
      input: { main: resolve(__dirname, 'index.html'), admin: resolve(__dirname, 'admin.html') }
    }
  }
});
