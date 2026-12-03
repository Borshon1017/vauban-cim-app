// Admin view: delete single reports and draw "blocked areas". Follows the app language (FR/EN) through i18n.js, read on every open.
// It opens INSIDE the main app as a full-screen overlay (typing "/adminview" in the search box), there is no separate page.
// It is loaded lazily (dynamic import), so visitors never download it. The login and the server (admin_* functions) still decide who is admin.
// It has its own Supabase client with its own storage key, so the admin sign-in and the anonymous visitor
// session of the main app (same origin) never overwrite each other.
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { createClient } from '@supabase/supabase-js';
import './admin.css';
import { cfg } from './config.js';
import { VAUBAN_RING, BBOX } from './vauban.js';
import { T, DEFAULT_LANG } from './i18n.js';

const MAX_BOUNDS = [[3.0, 50.585], [3.095, 50.68]];       // same as the main app
const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const PAGE = 150;
const emptyFC = { type: 'FeatureCollection', features: [] };
const SCORE_COLOR = { 1: '#e5484d', 2: '#f2b705', 3: '#25a56a' };
const SPOT_COLOR = '#6a4cff';

// language: same 'lang' key as main.js, read on every call (main.js has no change event)
function curLang() {
  let l = null;
  try { l = localStorage.getItem('lang'); } catch { /* private mode */ }
  return T[l] ? l : DEFAULT_LANG;
}
function t(key, vars) {
  const lang = curLang();
  let s = T[lang][key] ?? T.en[key] ?? key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
  if (lang === 'fr') s = s.replace(/ ([?!;:»])/g, '\u00a0$1').replace(/« /g, '«\u00a0');   // French typography, as main.js
  return s;
}

// created once, on first use
let supabase;
function client() {
  if (supabase === undefined) {
    supabase = cfg.supabaseUrl && cfg.supabaseKey
      ? createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { storageKey: 'vauban-admin-auth', persistSession: true, autoRefreshToken: true } })
      : null;
  }
  return supabase;
}

const template = () => `
  <header id="av-bar" class="av-bar">
    <h1>${t('admin.title')}</h1>
    <span id="av-who" class="av-who" hidden></span>
    <button type="button" id="av-btn-out" class="av-btn" hidden>${t('admin.signout')}</button>
    <button type="button" id="av-close" class="av-btn">${t('admin.close')}</button>
  </header>

  <main id="av-nobackend" class="av-card av-narrow" hidden>
    <h2>${t('admin.nobackend.title')}</h2>
    <p>${t('admin.nobackend.text')}</p>
  </main>

  <main id="av-login" class="av-card av-narrow" hidden>
    <h2>${t('admin.login.title')}</h2>
    <form id="av-login-form" autocomplete="on">
      <label>${t('admin.email')} <input id="av-email" type="email" autocomplete="username" required /></label>
      <label>${t('admin.password')} <input id="av-password" type="password" autocomplete="current-password" required /></label>
      <button type="submit" class="av-btn av-primary" id="av-btn-login">${t('admin.signin')}</button>
      <p id="av-login-msg" class="av-msg" role="alert" hidden></p>
    </form>
  </main>

  <main id="av-denied" class="av-card av-narrow" hidden>
    <h2>${t('admin.denied.title')}</h2>
    <p id="av-denied-msg">${t('admin.denied.text')}</p>
  </main>

  <div id="av-app" class="av-app" hidden>
    <div id="av-map-wrap" class="av-map-wrap">
      <div id="av-map" class="av-map" aria-label="${t('admin.aria.map')}"></div>
      <div id="av-draw-hint" class="av-draw-hint" hidden>${t('admin.draw.hint')}</div>
    </div>
    <aside id="av-panel" class="av-panel">
      <p id="av-status" class="av-msg" role="status" hidden></p>

      <section>
        <h2>${t('admin.zones.title')} <span id="av-zones-count" class="av-count"></span></h2>
        <button type="button" id="av-btn-new-zone" class="av-btn av-primary">${t('admin.zone.new')}</button>
        <div id="av-draw-box" class="av-draw-box" hidden>
          <p><span id="av-pt-count">${t('admin.points.one', { n: 0 })}</span>. ${t('admin.draw.help')}</p>
          <label>${t('admin.zone.name')} <input id="av-zone-label" type="text" maxlength="120" placeholder="${t('admin.zone.placeholder')}" /></label>
          <label class="av-check"><input id="av-zone-del" type="checkbox" checked /> ${t('admin.zone.deleteinside')}</label>
          <div class="av-row">
            <button type="button" id="av-btn-finish" class="av-btn av-primary" disabled>${t('admin.finish')}</button>
            <button type="button" id="av-btn-undo" class="av-btn" disabled>${t('admin.undo')}</button>
            <button type="button" id="av-btn-cancel" class="av-btn">${t('admin.cancel')}</button>
          </div>
        </div>
        <ul id="av-zones" class="av-list"></ul>
      </section>

      <section>
        <h2>${t('admin.reports.title')} <span id="av-reports-count" class="av-count"></span></h2>
        <p class="av-legend">
          <span><i class="av-dot" style="background:#e5484d"></i>${t('admin.legend.bad')}</span>
          <span><i class="av-dot" style="background:#f2b705"></i>${t('admin.legend.mid')}</span>
          <span><i class="av-dot" style="background:#25a56a"></i>${t('admin.legend.good')}</span>
          <span><i class="av-dot" style="background:#6a4cff"></i>${t('admin.legend.spot')}</span>
        </p>
        <ul id="av-reports" class="av-list"></ul>
        <button type="button" id="av-btn-more" class="av-btn" hidden>${t('admin.more')}</button>
      </section>
    </aside>
  </div>

  <div id="av-confirm" class="av-overlay" hidden>
    <div class="av-card av-box" role="alertdialog" aria-modal="true" aria-labelledby="av-confirm-text">
      <p id="av-confirm-text"></p>
      <div class="av-row">
        <button type="button" id="av-confirm-yes" class="av-btn av-danger">${t('admin.delete')}</button>
        <button type="button" id="av-confirm-no" class="av-btn">${t('admin.cancel')}</button>
      </div>
    </div>
  </div>`;

// state of the open view (all reset on every open)
let root = null, gen = 0;
let map = null, mapReady = null;
let reports = [], zones = [], shown = PAGE;
let drawing = false, pts = [];
let popup = null;
let cancelConfirm = null;          // set while the in-page confirm box is open
let inerted = [];                  // page elements made inert while the view is open
let prevFocus = null;

const $ = (id) => root.querySelector('#av-' + id);

/* ---------- small helpers ---------- */
function show(id) { for (const x of ['nobackend', 'login', 'denied', 'app']) $(x).hidden = x !== id; }
function status(text, kind) {
  const el = $('status'); el.textContent = text || ''; el.hidden = !text;
  el.className = 'av-msg' + (kind ? ' av-' + kind : '');
}
function fmtDate(iso) {
  try { return new Date(iso).toLocaleString(t('admin.dateLocale'), { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch { return iso || ''; }
}
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function errText(e) {
  const m = (e && e.message) || String(e);
  if (/not admin/i.test(m)) return 'NOT_ADMIN';
  if (/PGRST202|Could not find the function|schema cache/i.test(m)) return t('admin.err.notsql');
  if (/permission denied|JWT/i.test(m)) return t('admin.err.session');
  return t('admin.err.generic', { m });
}
// in-page confirm box (no window.confirm). Escape cancels the box only, not the whole view.
function confirmBox(text, yes = t('admin.delete')) {
  return new Promise((resolve) => {
    $('confirm-text').textContent = text; $('confirm-yes').textContent = yes; $('confirm').hidden = false;
    $('confirm-no').focus();
    const done = (v) => { cancelConfirm = null; $('confirm').hidden = true; $('confirm-yes').onclick = $('confirm-no').onclick = null; resolve(v); };
    cancelConfirm = () => done(false);
    $('confirm-yes').onclick = () => done(true); $('confirm-no').onclick = () => done(false);
  });
}
function reportTitle(r) {
  if (r.kind === 'obstacle') return t('admin.report.spot', { e: r.emoji || '' });
  return t('admin.report.title', { topic: t(r.topic === 'crowd' ? 'admin.topic.crowd' : 'admin.topic.safety'), score: ({ 1: t('admin.score.1'), 2: t('admin.score.2'), 3: t('admin.score.3') })[r.score] || '' });
}

/* ---------- open / close ---------- */
function onKey(e) {
  if (e.key !== 'Escape') return;
  e.preventDefault(); e.stopImmediatePropagation();      // the public app must not also react
  if (cancelConfirm) cancelConfirm(); else closeAdmin();
}

export function openAdmin() {
  if (root) return;                                      // already open
  const my = ++gen;
  prevFocus = document.activeElement;
  reports = []; zones = []; shown = PAGE; drawing = false; pts = []; popup = null; map = null; mapReady = null; cancelConfirm = null;
  root = document.createElement('div');
  root.id = 'admin-view'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', t('admin.aria.dialog'));
  root.innerHTML = template();
  // the public app stays untouched underneath, but unreachable by keyboard and screen readers
  inerted = [...document.body.children].filter((n) => !n.inert && n.tagName !== 'SCRIPT');
  inerted.forEach((n) => { n.inert = true; });
  document.body.append(root);
  document.addEventListener('keydown', onKey, true);
  wire();
  start(my).catch((e) => { if (my !== gen || !root) return; show('denied'); $('denied-msg').textContent = errText(e); });
}

export function closeAdmin() {
  if (!root) return;
  gen++;                                                 // drops every pending async step of this view
  document.removeEventListener('keydown', onKey, true);
  if (popup) { popup.remove(); popup = null; }
  if (map) { try { map.remove(); } catch { /* ignore */ } }   // frees the WebGL context
  if (import.meta.env.DEV) window.__adminMap = null;
  map = null; mapReady = null; cancelConfirm = null;
  root.remove(); root = null;
  inerted.forEach((n) => { n.inert = false; }); inerted = [];
  if (prevFocus && document.contains(prevFocus) && typeof prevFocus.focus === 'function') prevFocus.focus({ preventScroll: true });
  prevFocus = null;
}

/* ---------- auth ---------- */
async function start(my) {
  if (!client()) { show('nobackend'); $('close').focus(); return; }
  const { data: { session } } = await client().auth.getSession();
  if (my !== gen) return;
  if (!session || session.user.is_anonymous) { show('login'); $('email').focus(); return; }
  await enter(session, my);
}
async function enter(session, my) {
  $('who').textContent = session.user.email || ''; $('who').hidden = false; $('btn-out').hidden = false;
  const ok = await loadAll(true, my);
  if (!ok || my !== gen) return;
  show('app');
  await ensureMap();
  if (my !== gen) return;
  map.resize(); renderMap();
}

function wire() {
  $('close').onclick = closeAdmin;
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const my = gen;
    const msg = $('login-msg'); msg.hidden = true;
    $('btn-login').disabled = true;
    try {
      const { data, error } = await client().auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
      if (my !== gen) return;
      if (error) { msg.textContent = t('admin.login.bad'); msg.className = 'av-msg av-err'; msg.hidden = false; return; }
      $('password').value = '';
      await enter(data.session, my);
    } catch (err) { if (my === gen) { msg.textContent = errText(err); msg.className = 'av-msg av-err'; msg.hidden = false; } }
    finally { if (my === gen) $('btn-login').disabled = false; }
  });
  $('btn-out').onclick = async () => {
    const my = gen;
    try { await client().auth.signOut(); } catch { /* ignore */ }
    if (my !== gen) return;
    // back to the login form: forget the data and free the map
    if (popup) { popup.remove(); popup = null; }
    if (map) { try { map.remove(); } catch { /* ignore */ } map = null; mapReady = null; }
    if (import.meta.env.DEV) window.__adminMap = null;
    reports = []; zones = []; shown = PAGE; drawing = false; pts = [];
    $('who').hidden = true; $('btn-out').hidden = true;
    show('login'); $('email').focus();
  };
  $('btn-more').onclick = () => { shown += PAGE; renderLists(); };
  $('btn-new-zone').onclick = () => setDrawing(true);
  $('btn-cancel').onclick = () => setDrawing(false);
  $('btn-undo').onclick = () => { pts.pop(); renderDraft(); };
  $('btn-finish').onclick = finishZone;
}

/* ---------- data ---------- */
// returns false when this account is not allowed (the "denied" screen is shown)
async function loadAll(first, my = gen) {
  const [r, z] = await Promise.all([client().rpc('admin_list_reports'), client().rpc('admin_list_blocked_areas')]);
  if (my !== gen) return false;
  const error = r.error || z.error;
  if (error) {
    const msg = errText(error);
    if (msg === 'NOT_ADMIN') { $('denied-msg').textContent = t('admin.denied.ask'); show('denied'); return false; }
    if (first) { $('denied-msg').textContent = msg; show('denied'); return false; }
    status(msg, 'err'); return true;
  }
  reports = Array.isArray(r.data) ? r.data : []; zones = Array.isArray(z.data) ? z.data : [];
  renderLists(); if (map && mapReady) renderMap();
  return true;
}

/* ---------- map ---------- */
function ensureMap() {
  if (mapReady) return mapReady;
  const m = new maplibregl.Map({
    container: $('map'), style: STYLE,
    bounds: [[BBOX.w, BBOX.s], [BBOX.e, BBOX.n]], fitBoundsOptions: { padding: 30 },
    maxBounds: MAX_BOUNDS, minZoom: 11, maxZoom: 19, maxPitch: 0, pitchWithRotate: false, attributionControl: { compact: true }
  });
  map = m;
  m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  if (import.meta.env.DEV) window.__adminMap = m;
  mapReady = new Promise((res) => m.on('load', () => {
    m.addSource('area', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'Polygon', coordinates: [VAUBAN_RING] } } });
    m.addLayer({ id: 'area-line', type: 'line', source: 'area', paint: { 'line-color': '#3d4a8a', 'line-width': 2, 'line-opacity': 0.6 } });
    m.addSource('zones', { type: 'geojson', data: emptyFC });
    m.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': '#e5484d', 'fill-opacity': 0.3 } });
    m.addLayer({ id: 'zones-line', type: 'line', source: 'zones', paint: { 'line-color': '#c0272d', 'line-width': 2 } });
    m.addSource('reports', { type: 'geojson', data: emptyFC });
    m.addLayer({ id: 'reports-dot', type: 'circle', source: 'reports', paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 3, 16, 6, 19, 9],
      'circle-color': ['get', 'color'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5, 'circle-opacity': 0.92 } });
    m.addSource('draft', { type: 'geojson', data: emptyFC });
    m.addLayer({ id: 'draft-fill', type: 'fill', source: 'draft', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#e5484d', 'fill-opacity': 0.2 } });
    m.addLayer({ id: 'draft-line', type: 'line', source: 'draft', filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': '#c0272d', 'line-width': 2.5, 'line-dasharray': [2, 1.5] } });
    m.addLayer({ id: 'draft-pts', type: 'circle', source: 'draft', filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': 5.5, 'circle-color': '#fff', 'circle-stroke-color': '#c0272d', 'circle-stroke-width': 2.5 } });
    m.on('click', onMapClick);
    m.on('mouseenter', 'reports-dot', () => { if (!drawing) m.getCanvas().style.cursor = 'pointer'; });
    m.on('mouseleave', 'reports-dot', () => { m.getCanvas().style.cursor = ''; });
    res();
  }));
  return mapReady;
}
function reportsFC() {
  return { type: 'FeatureCollection', features: reports.map((r) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [r.lng, r.lat] },
    properties: { kind: r.kind, id: r.id, color: r.kind === 'obstacle' ? SPOT_COLOR : (SCORE_COLOR[r.score] || '#888') } })) };
}
function renderMap() {
  if (!map || !map.getSource('reports')) return;
  map.getSource('reports').setData(reportsFC());
  map.getSource('zones').setData({ type: 'FeatureCollection', features: zones.map((z) => ({ type: 'Feature', properties: { id: z.id }, geometry: z.polygon })) });
}
function onMapClick(e) {
  if (drawing) { pts.push([e.lngLat.lng, e.lngLat.lat]); renderDraft(); return; }
  const r = 10, hit = map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers: ['reports-dot'] });
  if (!hit.length) return;
  // several dots under the finger: take the nearest one
  const d2 = (f) => { const p = map.project(f.geometry.coordinates); return (p.x - e.point.x) ** 2 + (p.y - e.point.y) ** 2; };
  const best = hit.reduce((a, f) => (d2(f) < d2(a) ? f : a));
  const rep = reports.find((x) => x.kind === best.properties.kind && x.id === best.properties.id);
  if (rep) openPopup(rep);
}
function openPopup(r) {
  if (!map) return;
  if (popup) popup.remove();
  const box = el('div', 'av-pop');
  box.append(el('h3', '', reportTitle(r)));
  if (r.kind === 'feedback' && r.category) box.append(el('p', '', t('admin.pop.category', { c: r.category })));
  box.append(el('p', '', t('admin.pop.sent', { d: fmtDate(r.created_at) })));
  if (r.is_demo) box.append(el('p', '', t('admin.pop.demo')));
  if (r.comment) box.append(el('p', 'av-cmt', '« ' + r.comment + ' »'));
  const b = el('button', 'av-btn av-danger', t('admin.delete')); b.type = 'button';
  b.onclick = () => deleteReport(r);
  box.append(b);
  popup = new maplibregl.Popup({ offset: 10, maxWidth: '260px', className: 'av-popup' }).setLngLat([r.lng, r.lat]).setDOMContent(box).addTo(map);
}
async function deleteReport(r) {
  const my = gen;
  const ok = await confirmBox(t('admin.report.confirm'));
  if (!ok || my !== gen) return;
  if (popup) { popup.remove(); popup = null; }
  const { error } = await client().rpc('admin_delete_report', { p_kind: r.kind, p_id: r.id });
  if (my !== gen) return;
  if (error) { status(errText(error), 'err'); return; }
  status(t('admin.report.deleted'), 'ok');
  await loadAll(false, my);
}

/* ---------- lists ---------- */
function renderLists() {
  $('reports-count').textContent = `(${reports.length})`;
  const ul = $('reports'); ul.textContent = '';
  if (!reports.length) ul.append(el('li', 'av-empty', t('admin.reports.empty')));
  for (const r of reports.slice(0, shown)) {
    const li = el('li');
    const main = el('button', 'av-main'); main.type = 'button';
    const dot = el('i', 'av-dot'); dot.style.background = r.kind === 'obstacle' ? SPOT_COLOR : (SCORE_COLOR[r.score] || '#888');
    const title = el('span', 'av-t'); title.append(dot, document.createTextNode(reportTitle(r)));
    main.append(title, el('span', 'av-s', fmtDate(r.created_at) + (r.comment ? ' · ' + r.comment : '')));
    main.onclick = () => { if (map) { map.flyTo({ center: [r.lng, r.lat], zoom: Math.max(map.getZoom(), 17), duration: 500 }); openPopup(r); } };
    const del = el('button', 'av-btn av-small av-danger', t('admin.delete')); del.type = 'button'; del.onclick = () => deleteReport(r);
    li.append(main, del); ul.append(li);
  }
  $('btn-more').hidden = reports.length <= shown;

  $('zones-count').textContent = `(${zones.length})`;
  const zl = $('zones'); zl.textContent = '';
  if (!zones.length) zl.append(el('li', 'av-empty', t('admin.zones.empty')));
  for (const z of zones) {
    const li = el('li');
    const main = el('button', 'av-main'); main.type = 'button';
    main.append(el('span', 'av-t', z.label || t('admin.zone.unnamed')), el('span', 'av-s', t('admin.zone.added', { d: fmtDate(z.created_at) })));
    main.onclick = () => flyToZone(z);
    const del = el('button', 'av-btn av-small av-danger', t('admin.delete')); del.type = 'button';
    del.onclick = async () => {
      const my = gen;
      if (!(await confirmBox(t('admin.zone.confirm', { name: z.label || t('admin.zone.unnamed.inline') })))) return;
      if (my !== gen) return;
      const { error } = await client().rpc('admin_delete_blocked_area', { p_id: z.id });
      if (my !== gen) return;
      if (error) { status(errText(error), 'err'); return; }
      status(t('admin.zone.deleted'), 'ok'); await loadAll(false, my);
    };
    li.append(main, del); zl.append(li);
  }
}
function flyToZone(z) {
  if (!map) return;
  const rings = z.polygon.type === 'Polygon' ? [z.polygon.coordinates[0]] : z.polygon.coordinates.map((p) => p[0]);
  const all = rings.flat();
  const b = all.reduce((a, c) => [[Math.min(a[0][0], c[0]), Math.min(a[0][1], c[1])], [Math.max(a[1][0], c[0]), Math.max(a[1][1], c[1])]], [[all[0][0], all[0][1]], [all[0][0], all[0][1]]]);
  map.fitBounds(b, { padding: 60, maxZoom: 18, duration: 500 });
}

/* ---------- drawing a blocked area ---------- */
function renderDraft() {
  const f = [];
  if (pts.length >= 2) f.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts.length >= 3 ? [...pts, pts[0]] : pts } });
  if (pts.length >= 3) f.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...pts, pts[0]]] } });
  for (const p of pts) f.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } });
  if (map && map.getSource('draft')) map.getSource('draft').setData({ type: 'FeatureCollection', features: f });
  $('pt-count').textContent = t(pts.length > 1 ? 'admin.points.many' : 'admin.points.one', { n: pts.length });
  $('btn-finish').disabled = pts.length < 3; $('btn-undo').disabled = pts.length === 0;
}
function setDrawing(on) {
  drawing = on; pts = [];
  $('draw-box').hidden = !on; $('btn-new-zone').hidden = on; $('draw-hint').hidden = !on;
  $('map').classList.toggle('av-drawing', on);
  if (on) { if (popup) { popup.remove(); popup = null; } $('zone-label').value = ''; $('zone-del').checked = true; status(''); $('map-wrap').scrollIntoView({ block: 'nearest' }); }
  renderDraft();
}
async function finishZone() {
  if (pts.length < 3) return;
  const my = gen;
  const label = $('zone-label').value.trim(), del = $('zone-del').checked;
  const geo = { type: 'Polygon', coordinates: [[...pts, pts[0]]] };
  const btn = $('btn-finish'); btn.disabled = true;
  const { data, error } = await client().rpc('admin_add_blocked_area', { p_geojson: geo, p_label: label, p_delete_inside: del });
  if (my !== gen) return;
  if (error) { btn.disabled = false; status(errText(error), 'err'); return; }
  setDrawing(false);
  const n = (data && data.deleted) || 0;
  status(del ? t(n > 1 ? 'admin.zone.done.many' : 'admin.zone.done.one', { n }) : t('admin.zone.done.none'), 'ok');
  await loadAll(false, my);
}
