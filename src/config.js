// Server settings: the three public values the app needs (Supabase URL, Supabase public key, assistant URL).
// They come from the built-in VITE_* values (.env at build time). The published app uses nothing else:
// no override in the browser. In local development (npm run dev) the Settings dialog has a section that
// writes these values into .env for you (see dev-servers.js, which is not part of the production build).
// This is a public web app: only public values belong here. The AI key never does.

export const cfg = {
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL || '',
  supabaseKey: import.meta.env.VITE_SUPABASE_ANON_KEY || '',
  agentUrl: import.meta.env.VITE_AGENT_URL || ''
};
