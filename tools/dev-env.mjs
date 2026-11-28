// Dev-only helper for the Settings dialog: lets the "Configure servers" section read and write two lines of the root
// .env while you run `npm run dev`. It is a Vite plugin with apply: 'serve', so it does not exist in `npm run build`
// or in the published app.
//
// What it can touch (an allow-list, nothing else is ever read back or changed):
//   .env   VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY   (public values)
// It never touches agent/.env: the project's own AI key is managed by hand there.
// GET  /__dev/env  -> the two values.
// POST /__dev/env  -> { values: { VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY } } sets both in one write (all or nothing),
//                     or { key, value } for a single one.
// Every other line, comment, blank line, the order and the file mode are kept as they are.
//
// Safety: the request must come from this machine, to localhost on the dev port, from a page of the dev server itself
// (Origin), with the header X-Vauban-Dev: 1 and a JSON body. A page on another website cannot meet all of that.
// VAUBAN_DEV_ENV_DIR points the plugin at another folder (used by the tests; it holds .env).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PUBLIC_KEYS = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'];
const MAX_BODY = 4096;

/* ---------- .env text helpers (line based, everything else is kept byte for byte) ---------- */
const lineRe = (name) => new RegExp('^(\\s*(?:export\\s+)?' + name + '\\s*=[ \\t]*)(.*)$');
function splitLines(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  return { lines, eol };
}
export function parseValue(raw) {
  let v = String(raw).trim();
  if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) return v.slice(1, -1);
  return v.replace(/\s+#.*$/, '').trim();
}
export function getEnvValue(text, name) {                    // last assignment wins, like dotenv
  const re = lineRe(name); let found = null;
  for (const l of splitLines(text).lines) { const m = l.match(re); if (m) found = parseValue(m[2]); }
  return found;
}
// returns the new text with `name` set to `value` (last existing line, or appended)
export function setEnvValue(text, name, value) {
  const { lines, eol } = splitLines(text), re = lineRe(name);
  let at = -1;
  lines.forEach((l, i) => { if (re.test(l)) at = i; });
  if (at >= 0) { lines[at] = lines[at].match(re)[1] + value; return lines.join(eol); }
  if (text === '') return `${name}=${value}${eol}`;
  const endsNl = text.endsWith('\n');
  return text + (endsNl ? '' : eol) + `${name}=${value}${eol}`;
}
/* ---------- validation: returns { value } or { error } (the message never contains the value) ---------- */
function jwtRole(v) {
  const p = String(v).split('.');
  if (p.length !== 3) return null;
  try { const o = JSON.parse(Buffer.from(p[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); return o && typeof o === 'object' ? o : null; } catch { return null; }
}
const SECRET_RE = /^(gsk_|sk-|sk_|rk_|xai-|ghp_|gho_|github_pat_|glpat-|hf_|AIza|AKIA|sb_secret_|Bearer\s)/i;
export function validate(key, raw) {
  if (typeof raw !== 'string') return { error: 'value must be text' };
  const value = raw.replace(/[\r\n]+/g, '').trim();             // no newline can ever reach the file
  if (/[\u0000-\u001f\u007f]/.test(value)) return { error: 'control characters' };
  if (!value) return { value };                                 // empty clears a public value
  if (/[\s"'`$\\#]/.test(value)) return { error: 'spaces, quotes and $ # \\ are not allowed' };
  if (key === 'VITE_SUPABASE_ANON_KEY') {
    if (/^sb_secret_/i.test(value)) return { error: 'service key refused' };
    if (SECRET_RE.test(value)) return { error: 'looks like a secret key' };
    if (/^sb_publishable_/i.test(value)) return { value };
    const o = jwtRole(value);
    if (!o) return { error: 'not a Supabase public key' };
    if (String(o.role || '').toLowerCase() === 'service_role') return { error: 'service key refused' };
    return { value };
  }
  let u; try { u = new URL(value); } catch { return { error: 'not a valid URL' }; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return { error: 'must be an http(s) URL without a password' };
  if (SECRET_RE.test(value)) return { error: 'looks like a secret key' };
  return { value };
}

/* ---------- files ---------- */
function writeAtomic(file, text, defaultMode = 0o600) {
  let target = file, mode = defaultMode;
  try { const st = fs.lstatSync(file); if (st.isSymbolicLink()) target = fs.realpathSync(file); mode = fs.statSync(target).mode & 0o777; } catch { /* new file */ }
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
}
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

export function createEnvStore(dir) {
  const rootFile = path.join(dir, '.env');
  return {
    read() {
      const root = readText(rootFile) || '';
      const out = {}; PUBLIC_KEYS.forEach((k) => { out[k] = getEnvValue(root, k) || ''; });
      return out;
    },
    set(values) {                                              // { KEY: value }, already validated; one write for all of them
      const keys = Object.keys(values);
      if (!keys.length || keys.some((k) => !PUBLIC_KEYS.includes(k))) throw Object.assign(new Error('key not allowed'), { status: 400 });
      let text = readText(rootFile) ?? '';
      keys.forEach((k) => { text = setEnvValue(text, k, values[k]); });
      writeAtomic(rootFile, text, 0o644);
      return { file: '.env' };
    }
  };
}

/* ---------- the request handler (framework free: (req, res, next)) ---------- */
const HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}
export function createHandler({ dir, getPort }) {
  const store = createEnvStore(dir);
  return function handler(req, res, next) {
    const url = (req.url || '').split('?')[0];
    if (url !== '/__dev/env') return next();
    const port = String(getPort());
    const okHost = HOSTS.some((h) => req.headers.host === `${h}:${port}`);
    const origin = req.headers.origin;
    const okOrigin = origin === undefined ? req.method === 'GET' : HOSTS.some((h) => origin === `http://${h}:${port}`);
    const site = req.headers['sec-fetch-site'];
    if (!isLoopback(req.socket.remoteAddress) || !okHost || !okOrigin || (site && site !== 'same-origin' && site !== 'none')) return send(res, 403, { error: 'forbidden' });
    if (req.method === 'GET') {
      try { return send(res, 200, store.read()); } catch { return send(res, 500, { error: 'cannot read the .env files' }); }
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
    if (req.headers['x-vauban-dev'] !== '1' || !/^application\/json\b/i.test(req.headers['content-type'] || '')) return send(res, 403, { error: 'forbidden' });
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'invalid JSON' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'invalid JSON' });
      const raw = body.values && typeof body.values === 'object' && !Array.isArray(body.values) ? body.values : { [body.key]: body.value };
      const keys = Object.keys(raw);
      if (!keys.length || keys.some((k) => !PUBLIC_KEYS.includes(k))) return send(res, 400, { error: 'key not allowed' });
      const clean = {};
      for (const k of keys) {
        const v = validate(k, raw[k]);
        if (v.error) return send(res, 422, { error: v.error, key: k });
        clean[k] = v.value;
      }
      try { send(res, 200, { ok: true, ...store.set(clean) }); }
      catch (e) { send(res, e.status || 500, { error: e.status ? e.message : 'could not write the file' }); }
    });
  };
}

export function devEnvPlugin() {
  return {
    name: 'vauban-dev-env',
    apply: 'serve',
    configureServer(server) {
      const dir = process.env.VAUBAN_DEV_ENV_DIR || server.config.root;
      const getPort = () => { const a = server.httpServer && server.httpServer.address(); return a && typeof a === 'object' ? a.port : server.config.server.port; };
      server.middlewares.use(createHandler({ dir, getPort }));
    }
  };
}
