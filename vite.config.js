import { defineConfig } from 'vite';
import { devEnvPlugin } from './tools/dev-env.mjs';

// devEnvPlugin only runs in `npm run dev` (apply: 'serve'): it lets the Settings dialog edit .env while developing.
// One page only. The admin view is a lazy chunk (src/admin.js) opened from the search box, there is no admin page.
export default defineConfig({
  plugins: [devEnvPlugin()]
});
