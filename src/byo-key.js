// "AI assistant" (public Settings section). A visitor picks a provider, pastes their own key, optionally a model, and
// presses Save. From then on the assistant uses those values in this browser instead of the project's default.
// Nothing is read from .env. The key lives only in this browser (localStorage through the store wrapper, plus memory)
// and is sent only as request headers to the assistant server (chat.js): never in a URL, never logged, never saved
// by the server. Remove goes back to the project's key.
import { cfg } from './config.js';

const LS = 'byo-llm';
const KEY_RE = /^[A-Za-z0-9._~+\/=-]{8,400}$/, NEW_KEY_RE = /^[A-Za-z0-9._~+\/=-]{16,400}$/, MODEL_RE = /^[A-Za-z0-9._:\/-]{1,100}$/, ID_RE = /^[a-z0-9_-]{1,32}$/;
let current = null;                                   // { provider, key, model }

export function loadByo(store) {
  try {
    const o = JSON.parse(store.get(LS) || 'null');
    if (o && ID_RE.test(o.provider || '') && KEY_RE.test(o.key || '') && (!o.model || MODEL_RE.test(o.model))) current = { provider: o.provider, key: o.key, model: o.model || '' };
  } catch { current = null; }
}
// headers for POST /api/chat; empty when no key is set
export function byoHeaders() {
  if (!current) return {};
  const h = { 'X-LLM-Key': current.key, 'X-LLM-Provider': current.provider };
  if (current.model) h['X-LLM-Model'] = current.model;
  return h;
}

// "gsk_abcdef…3fA" -> "gsk_••••••3fA"
export const maskKey = (k) => (k.length > 12 ? k.slice(0, 4) + '••••••' + k.slice(-3) : '••••••••');

export function initByoKey({ $, t, store }) {
  loadByo(store);
  const det = $('byo'), prov = $('byo-prov'), keyEl = $('byo-key'), modelEl = $('byo-model');
  let providers = null, failed = false, err = null, done = false;
  const base = () => (cfg.agentUrl || '').replace(/\/$/, '');
  const persist = () => { try { if (current) store.set(LS, JSON.stringify(current)); else store.remove ? store.remove(LS) : store.set(LS, ''); } catch { /* blocked */ } };
  const pick = () => (providers || []).find((p) => p.id === prov.value);
  const labelOf = (id) => { const p = (providers || []).find((x) => x.id === id); return p ? p.label : id; };

  function normalize(j) {
    const list = Array.isArray(j) ? j : j && Array.isArray(j.providers) ? j.providers : [];
    return list.map((p) => ({ id: String(p.id || ''), label: String(p.label || p.name || p.id || ''), model: String(p.default_model || p.model || ''),
      link: String(p.key_url || p.link || p.url || p.get_key_url || '') })).filter((p) => ID_RE.test(p.id));
  }
  async function loadProviders() {
    if (providers || failed || !base()) return;
    try { const r = await fetch(base() + '/api/providers'); if (!r.ok) throw 0; providers = normalize(await r.json()); if (!providers.length) throw 0; }
    catch { failed = true; }
    prov.innerHTML = '';
    (providers || []).forEach((p) => { const o = document.createElement('option'); o.value = p.id; o.textContent = p.label; prov.appendChild(o); });
    if (current && (providers || []).some((p) => p.id === current.provider)) prov.value = current.provider;
    render();
  }
  function render() {
    det.hidden = !base();
    $('byo-unavail').hidden = !failed; $('byo-form').style.display = failed ? 'none' : 'grid';
    const p = pick(), a = $('byo-link');
    a.hidden = !(p && /^https:\/\//.test(p.link)); if (p) { a.href = p.link; a.textContent = t('byo.link', { p: p.label }); }
    modelEl.placeholder = p ? p.model : '';
    keyEl.placeholder = current ? maskKey(current.key) : '';
    const shown = keyEl.type === 'text', eye = $('byo-eye');
    eye.setAttribute('aria-label', t(shown ? 'byo.hide' : 'byo.show')); eye.title = t(shown ? 'byo.hide' : 'byo.show');
    eye.querySelector('use').setAttribute('href', shown ? '#i-eye-off' : '#i-eye');
    $('byo-err').textContent = err ? t(err) : ''; keyEl.setAttribute('aria-invalid', String(err === 'byo.err.key')); modelEl.setAttribute('aria-invalid', String(err === 'byo.err.model'));
    const st = $('byo-state');
    st.textContent = current ? t('byo.used', { p: labelOf(current.provider) }) : t('byo.none'); st.dataset.kind = current ? 'ok' : '';
    $('byo-mask').textContent = current ? maskKey(current.key) + (current.model ? ' · ' + current.model : '') : ''; $('byo-mask').hidden = !current;
    const ok = $('byo-ok'); ok.textContent = done ? t('byo.saved') : ''; ok.dataset.kind = done ? 'ok' : '';
    $('byo-rm').hidden = !current;
  }
  // nothing is stored until Save is pressed
  function save() {
    const key = keyEl.value.trim(), model = modelEl.value.trim();
    err = null; done = false;
    if (model && !MODEL_RE.test(model)) err = 'byo.err.model';
    else if (!prov.value) err = 'byo.err.key';
    else if (key) { if (!NEW_KEY_RE.test(key)) err = 'byo.err.key'; }
    else if (!current || current.provider !== prov.value) err = 'byo.err.empty';   // nothing to keep: a key is needed
    if (!err) {
      current = { provider: prov.value, key: key || current.key, model };
      persist(); keyEl.value = ''; if (keyEl.type === 'text') { keyEl.type = 'password'; $('byo-eye').setAttribute('aria-pressed', 'false'); }
      done = true;
    }
    render();
  }
  $('byo-save').onclick = save;
  [keyEl, modelEl, prov].forEach((el) => { el.addEventListener('input', () => { if (err || done) { err = null; done = false; render(); } }); });
  prov.addEventListener('change', render);
  [keyEl, modelEl].forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }));
  $('byo-eye').onclick = () => { keyEl.type = keyEl.type === 'password' ? 'text' : 'password'; $('byo-eye').setAttribute('aria-pressed', String(keyEl.type === 'text')); render(); };
  $('byo-rm').onclick = () => { current = null; keyEl.value = ''; modelEl.value = ''; err = null; done = false; persist(); render(); };
  det.addEventListener('toggle', () => { if (det.open) loadProviders(); });
  if (current) modelEl.value = current.model;
  render();
  if (current) loadProviders();                        // so the saved provider is selected
  return { render };
}
