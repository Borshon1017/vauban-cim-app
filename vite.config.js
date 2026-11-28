import { defineConfig } from 'vite';
import { devEnvPlugin } from './tools/dev-env.mjs';

// devEnvPlugin only runs in `npm run dev` (apply: 'serve'): it lets the Settings dialog edit .env while developing.
export default defineConfig({
  plugins: [devEnvPlugin()]
});
