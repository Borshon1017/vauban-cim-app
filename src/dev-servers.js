// DEV ONLY. The "Configure servers" section of Settings, shown by `npm run dev` and never in the production build
// (settings.js loads this file only under `if (import.meta.env.DEV)`, which Vite removes when building).
// Two fields: the Supabase address and the Supabase public key. They are read from the root .env and written back
// only when you press Save (through the dev server, tools/dev-env.mjs, GET/POST /__dev/env).
// The assistant address (VITE_AGENT_URL) and the project's AI key are not edited here.
import './dev-servers.css';

const TEXT = {
  fr: {
    summary: 'Configurer les serveurs',
    note: 'Mode développement seulement. Les deux valeurs sont écrites dans le fichier .env de ton projet quand tu appuies sur Enregistrer.',
    url: 'Adresse Supabase (URL)', key: 'Clé publique Supabase (anon)', show: 'Afficher la clé', hide: 'Masquer la clé',
    save: 'Enregistrer', test: 'Tester la connexion',
    saved: 'Enregistré dans .env', saving: 'Enregistrement…',
    hintVite: 'Après l’enregistrement, Vite recharge l’application tout seul.',
    loadErr: 'Impossible de lire le fichier .env. Le serveur de développement répond-il ?',
    errUrl: 'L’adresse doit commencer par http:// ou https://, sans espace.',
    errKey: 'Cette clé n’a pas le bon format. Copie la clé « anon » ou « publishable » du projet Supabase.',
    errService: 'Cette clé est une clé secrète (service_role). Elle ne doit jamais être dans une application publique. Utilise la clé publique « anon ».',
    errSecret: 'Cela ressemble à une clé secrète. Seule la clé publique Supabase va ici.',
    errSrv: 'Refusé par le serveur : ',
    sbOk: 'Supabase : OK', sbFail: 'Supabase : échec', sbNone: 'Supabase : pas d’adresse ou de clé', testing: 'Test en cours…'
  },
  en: {
    summary: 'Configure servers',
    note: 'Development mode only. Both values are written to the .env file of your project when you press Save.',
    url: 'Supabase address (URL)', key: 'Supabase public key (anon)', show: 'Show key', hide: 'Hide key',
    save: 'Save', test: 'Test connection',
    saved: 'Saved to .env', saving: 'Saving…',
    hintVite: 'After saving, Vite reloads the app by itself.',
    loadErr: 'Cannot read the .env file. Is the dev server running?',
    errUrl: 'The address must start with http:// or https://, with no spaces.',
    errKey: 'This key does not have the right format. Copy the “anon” or “publishable” key from the Supabase project.',
    errService: 'This key is a secret key (service_role). It must never be in a public app. Use the public “anon” key.',
    errSecret: 'This looks like a secret key. Only the public Supabase key goes here.',
    errSrv: 'Refused by the server: ',
    sbOk: 'Supabase: OK', sbFail: 'Supabase: failed', sbNone: 'Supabase: no address or key', testing: 'Testing…'
  }
};

const SECRET_RE = /^(gsk_|sk-|sk_|rk_|xai-|ghp_|gho_|github_pat_|glpat-|hf_|AIza|AKIA|sb_secret_|Bearer\s)/i;
function jwtPayload(v) {
  const p = String(v).split('.');
  if (p.length !== 3) return null;
  try { const b = p[1].replace(/-/g, '+').replace(/_/g, '/'); const o = JSON.parse(atob(b + '='.repeat((4 - (b.length % 4)) % 4))); return o && typeof o === 'object' ? o : null; } catch { return null; }
}
// each check returns null when fine, or the text key of the error (the server checks again; this is for a quick answer)
const CHECKS = {
  VITE_SUPABASE_URL(v) {
    if (!v) return null;
    if (SECRET_RE.test(v)) return 'errSecret';
    let u; try { u = new URL(v); } catch { return 'errUrl'; }
    return /^https?:$/.test(u.protocol) && !u.username && !u.password && !/[\s"'`$\\#]/.test(v) ? null : 'errUrl';
  },
  VITE_SUPABASE_ANON_KEY(v) {
    if (!v) return null;
    if (/\s/.test(v)) return 'errKey';
    if (/^sb_secret_/i.test(v)) return 'errService';
    if (SECRET_RE.test(v)) return 'errSecret';
    if (/^sb_publishable_/i.test(v)) return null;
    const p = jwtPayload(v);
    if (!p) return 'errKey';
    return String(p.role || '').toLowerCase() === 'service_role' ? 'errService' : null;
  }
};

export function initDevServers({ $, getLang }) {
  const D = (k) => (TEXT[getLang()] || TEXT.fr)[k] ?? TEXT.en[k] ?? k;
  const card = $('settings').querySelector('.card');
  const det = document.createElement('details');
  det.id = 'srv'; det.className = 'srv';
  det.innerHTML = `
    <summary><span data-k="summary"></span><svg class="ic chev" aria-hidden="true"><use href="#i-chev"/></svg></summary>
    <p class="muted hint" data-k="note"></p>
    <label class="field" for="cfg-url"><span data-k="url"></span><input type="text" id="cfg-url" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="url"></label>
    <p class="msg fld-st" id="st-url" role="status"></p>
    <label class="field" for="cfg-key"><span data-k="key"></span>
      <span class="pw"><input type="password" id="cfg-key" autocomplete="off" autocapitalize="off" spellcheck="false"><button id="cfg-eye" class="pw-eye" type="button" aria-pressed="false"><svg class="ic" aria-hidden="true"><use href="#i-eye"/></svg></button></span></label>
    <p class="msg fld-st" id="st-key" role="status"></p>
    <div class="tool-row">
      <button id="cfg-save" class="btn primary" type="button" data-k="save"></button>
      <button id="cfg-test" class="btn soft" type="button" data-k="test"></button>
    </div>
    <p class="muted hint" id="cfg-msg" role="status"></p>
    <p class="muted hint" data-k="hintVite"></p>`;
  card.insertBefore(det, $('s-byo') || $('byo') || $('s-close'));

  const KEYS = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'];
  const F = { VITE_SUPABASE_URL: $('cfg-url'), VITE_SUPABASE_ANON_KEY: $('cfg-key') };
  const ST = { VITE_SUPABASE_URL: $('st-url'), VITE_SUPABASE_ANON_KEY: $('st-key') };
  const status = {};                      // key -> { key (text key), kind, raw }
  let loaded = false, busy = false, last = null;   // last = { key, kind, raw } for the message under the buttons

  const setStatus = (k, key, kind, raw) => { status[k] = key ? { key, kind, raw } : null; paintStatus(); };
  function paintStatus() {
    KEYS.forEach((k) => {
      const s = status[k];
      ST[k].textContent = s ? D(s.key) + (s.raw || '') : '';
      ST[k].dataset.kind = s ? s.kind || '' : '';
      F[k].setAttribute('aria-invalid', String(Boolean(s && s.kind === 'err')));
    });
    const m = $('cfg-msg');
    m.textContent = last ? D(last.key) + (last.raw || '') : ''; m.dataset.kind = last ? last.kind || '' : '';
  }
  const setMsg = (key, kind, raw) => { last = key ? { key, kind, raw } : null; paintStatus(); };
  function render() {
    det.querySelectorAll('[data-k]').forEach((el) => { el.textContent = D(el.dataset.k); });
    const shown = F.VITE_SUPABASE_ANON_KEY.type === 'text', eye = $('cfg-eye');
    eye.setAttribute('aria-label', D(shown ? 'hide' : 'show')); eye.title = D(shown ? 'hide' : 'show');
    eye.querySelector('use').setAttribute('href', shown ? '#i-eye-off' : '#i-eye');
    $('cfg-save').disabled = !loaded || busy;
    paintStatus();
  }

  async function call(method, body) {
    const init = { method, headers: {}, cache: 'no-store' };
    if (body) { init.headers['Content-Type'] = 'application/json'; init.headers['X-Vauban-Dev'] = '1'; init.body = JSON.stringify(body); }
    const r = await fetch('/__dev/env', init);
    let j = null; try { j = await r.json(); } catch { /* not JSON */ }
    if (!r.ok || !j) throw new Error((j && j.error) || String(r.status));
    return j;
  }

  async function load() {
    try {
      const j = await call('GET');
      KEYS.forEach((k) => { F[k].value = j[k] || ''; status[k] = null; });
      loaded = true; setMsg(null);
    } catch { loaded = false; setMsg('loadErr', 'warn'); }
    render();
  }

  // nothing is written until this button is pressed; both values go in one request
  async function save() {
    if (!loaded || busy) return;
    const values = {}; let bad = false;
    KEYS.forEach((k) => { values[k] = F[k].value.trim(); const e = CHECKS[k](values[k]); setStatus(k, e, e ? 'err' : undefined); if (e) bad = true; });
    if (bad) { setMsg(null); return; }
    busy = true; setMsg('saving'); render();
    try { await call('POST', { values }); setMsg('saved', 'ok'); }
    catch (e) { setMsg('errSrv', 'err', e.message); }
    busy = false; render();
  }
  $('cfg-save').onclick = save;
  KEYS.forEach((k) => F[k].addEventListener('input', () => { if (status[k]) setStatus(k, null); }));

  $('cfg-eye').onclick = () => { const f = F.VITE_SUPABASE_ANON_KEY; f.type = f.type === 'password' ? 'text' : 'password'; $('cfg-eye').setAttribute('aria-pressed', String(f.type === 'text')); render(); };

  async function probe(url, init) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
    try { const r = await fetch(url, { ...init, signal: ctl.signal }); return r.ok; } catch { return false; } finally { clearTimeout(timer); }
  }
  $('cfg-test').onclick = async () => {
    if (busy) return;
    const v = (k) => F[k].value.trim();
    let bad = false; KEYS.forEach((k) => { const e = CHECKS[k](v(k)); setStatus(k, e, e ? 'err' : undefined); if (e) bad = true; });
    if (bad) return;
    busy = true; $('cfg-test').disabled = true; setMsg('testing');
    const u = v('VITE_SUPABASE_URL'), key = v('VITE_SUPABASE_ANON_KEY');
    const sb = !u || !key ? 'sbNone' : (await probe(`${u.replace(/\/$/, '')}/rest/v1/categories?select=code&limit=1`, { headers: { apikey: key, Authorization: `Bearer ${key}` } })) ? 'sbOk' : 'sbFail';
    setMsg(sb, sb === 'sbOk' ? 'ok' : 'warn');
    busy = false; $('cfg-test').disabled = false;
  };

  det.addEventListener('toggle', () => { if (det.open) load(); });   // values load when the section opens
  return { render, load };
}
