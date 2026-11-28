// Settings dialog: data source (server or local database), local-data tools (export, import, reset) and the
// "show only today's reports" switch. In local development (npm run dev) a "Configure servers" section is added by
// dev-servers.js; the production build does not contain it.

import { initByoKey } from './byo-key.js';

const MAX_FILE = 20 * 1024 * 1024;

export function initSettings({ $, t, getLang, store, isLocked, getUseLocal, setUseLocal, getLocalDb, getTodayOnly, setTodayOnly, onDataChanged }) {
  let msg = { local: null };                          // { key, vars, kind } so texts follow the language
  let dev = null;                                     // the dev-only servers section (npm run dev)

  /* ---------- in-app confirm (not window.confirm) ---------- */
  function askConfirm({ title, text, actions }) {
    return new Promise((resolve) => {
      const el = $('confirm'), box = $('cf-actions'), prevFocus = document.activeElement;
      $('cf-title').textContent = title; $('cf-text').textContent = text;
      box.innerHTML = '';
      const done = (v) => { document.removeEventListener('keydown', onKey, true); el.hidden = true; if (prevFocus && document.contains(prevFocus)) prevFocus.focus({ preventScroll: true }); resolve(v); };
      actions.forEach((a) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ' + (a.primary ? 'primary' : 'soft'); b.textContent = a.label; b.onclick = () => done(a.value); box.appendChild(b);
      });
      $('cf-close').onclick = () => done(null);                              // the x at the top right cancels
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
        else if (e.key === 'Tab') { const items = [...box.querySelectorAll('button'), $('cf-close')], i = items.indexOf(document.activeElement); e.preventDefault(); items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus(); }
      };
      document.addEventListener('keydown', onKey, true);
      el.hidden = false; box.querySelector('button').focus({ preventScroll: true });
    });
  }

  /* ---------- rendering ---------- */
  const setMsg = (which, key, vars, kind) => { msg[which] = key ? { key, vars, kind } : null; renderMsgs(); };
  function renderMsgs() {
    const paint = (el, m) => { el.textContent = m ? t(m.key, m.vars) : ''; el.dataset.kind = m ? m.kind || '' : ''; };
    paint($('loc-msg'), msg.local);
  }
  async function renderStats() {
    const db = getLocalDb(), el = $('local-stats');
    if (!getUseLocal()) { el.textContent = ''; return; }
    const st = await db.stats();
    el.textContent = t('local.stats', { f: st.feedback, o: st.obstacles }) + (st.persistent ? '' : ' ' + t('local.memory'));
  }
  function render() {
    const local = getUseLocal(), lock = isLocked();
    $('set-local').checked = local; $('set-local').disabled = lock;
    $('src-note').textContent = lock ? t('settings.source.locked') : t(local ? 'settings.source.on' : 'settings.source.off');
    $('local-tools').hidden = !local;
    $('set-today').checked = getTodayOnly();
    $('today-note').textContent = t(getTodayOnly() ? 'settings.today.on' : 'settings.today.off');
    renderMsgs(); renderStats();
    byo.render();
    if (dev) dev.render();
  }

  /* ---------- source ---------- */
  $('set-local').addEventListener('change', () => { setUseLocal($('set-local').checked); render(); });
  $('set-today').addEventListener('change', () => { setTodayOnly($('set-today').checked); render(); onDataChanged(); });

  /* ---------- local data tools ---------- */
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type })), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  $('loc-export').onclick = async () => {
    const data = await getLocalDb().exportData();
    download(`vauban-local-data-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
    setMsg('local', 'local.export.done');
  };
  $('loc-import').onclick = () => { $('loc-file').value = ''; $('loc-file').click(); };
  $('loc-file').onchange = async () => {
    const f = $('loc-file').files[0]; if (!f) return;
    if (f.size > MAX_FILE) { setMsg('local', 'local.import.size', null, 'err'); return; }
    let obj; try { obj = JSON.parse(await f.text()); } catch { setMsg('local', 'local.import.bad', null, 'err'); return; }
    const db = getLocalDb(), v = db.validateImport(obj);
    if (!v.ok) { setMsg('local', v.reason === 'size' ? 'local.import.size' : v.reason === 'rows' ? 'local.import.rows' : 'local.import.bad', null, 'err'); return; }
    const choice = await askConfirm({ title: t('local.import.title'), text: t('local.import.text', { f: v.feedback.length, o: v.obstacles.length }) + (v.skipped ? t('local.import.skipped', { n: v.skipped }) : ''),
      actions: [{ label: t('local.import.merge'), value: 'merge', primary: true }, { label: t('local.import.replace'), value: 'replace' }] });
    if (!choice) return;
    const n = await db.importData(v, choice);
    setMsg('local', 'local.import.done', { f: n.feedback, o: n.obstacles }); renderStats(); onDataChanged();
  };
  $('loc-reset').onclick = async () => {
    const ok = await askConfirm({ title: t('local.reset.title'), text: t('local.reset.text'), actions: [{ label: t('local.reset.go'), value: true, primary: true }] });
    if (!ok) return;
    await getLocalDb().resetDemo();
    setMsg('local', 'local.reset.done'); renderStats(); onDataChanged();
  };

  const byo = initByoKey({ $, t, store });

  /* ---------- servers (local development only; Vite removes this block from the production build) ---------- */
  if (import.meta.env.DEV) {
    import('./dev-servers.js').then((m) => { dev = m.initDevServers({ $, t, getLang, askConfirm }); dev.render(); });
  }

  return { render, askConfirm };
}
