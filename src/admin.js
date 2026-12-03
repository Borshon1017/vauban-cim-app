// Admin page (admin.html): delete single reports and draw "blocked areas". French only. Not linked from the app.
// It has its own Supabase client with its own storage key, so the admin sign-in and the anonymous visitor
// session of the main app (same origin) never overwrite each other.
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { createClient } from '@supabase/supabase-js';
import './admin.css';
import { cfg } from './config.js';
import { VAUBAN_RING, BBOX } from './vauban.js';

const $ = (id) => document.getElementById(id);
const MAX_BOUNDS = [[3.0, 50.585], [3.095, 50.68]];       // same as the main app
const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const PAGE = 150;
const emptyFC = { type: 'FeatureCollection', features: [] };
const SCORE_COLOR = { 1: '#e5484d', 2: '#f2b705', 3: '#25a56a' };
const SPOT_COLOR = '#6a4cff';

const supabase = cfg.supabaseUrl && cfg.supabaseKey
  ? createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { storageKey: 'vauban-admin-auth', persistSession: true, autoRefreshToken: true } })
  : null;

let map = null, mapReady = null;
let reports = [], zones = [], shown = PAGE;
let drawing = false, pts = [];
let popup = null;

/* ---------- small helpers ---------- */
function show(id) { for (const x of ['nobackend', 'login', 'denied', 'app']) $(x).hidden = x !== id; }
function status(text, kind) {
  const el = $('status'); el.textContent = text || ''; el.hidden = !text;
  el.className = 'msg' + (kind ? ' ' + kind : '');
}
function fmtDate(iso) {
  try { return new Date(iso).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch { return iso || ''; }
}
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function errText(e) {
  const m = (e && e.message) || String(e);
  if (/not admin/i.test(m)) return 'NOT_ADMIN';
  if (/PGRST202|Could not find the function|schema cache/i.test(m)) return "Le script supabase/14_admin.sql n'a pas encore été exécuté dans la base.";
  if (/permission denied|JWT/i.test(m)) return 'Session expirée. Reconnecte-toi.';
  return 'Erreur : ' + m;
}
// in-page confirm box (no window.confirm)
function confirmBox(text, yes = 'Supprimer') {
  return new Promise((resolve) => {
    $('confirm-text').textContent = text; $('confirm-yes').textContent = yes; $('confirm').hidden = false;
    $('confirm-no').focus();
    const done = (v) => { $('confirm').hidden = true; $('confirm-yes').onclick = $('confirm-no').onclick = null; document.removeEventListener('keydown', key); resolve(v); };
    const key = (e) => { if (e.key === 'Escape') done(false); };
    document.addEventListener('keydown', key);
    $('confirm-yes').onclick = () => done(true); $('confirm-no').onclick = () => done(false);
  });
}
const KIND_LABEL = { feedback: 'Signalement', obstacle: 'Spot' };
function reportTitle(r) {
  if (r.kind === 'obstacle') return `Spot ${r.emoji || ''}`;
  return `${r.topic === 'crowd' ? 'Affluence' : 'Sécurité'} · ${({ 1: 'mauvais', 2: 'moyen', 3: 'bon' })[r.score] || ''}`;
}

/* ---------- auth ---------- */
async function start() {
  if (!supabase) { show('nobackend'); return; }
  const { data: { session } } = await supabase.auth.getSession();
  if (!session || session.user.is_anonymous) { show('login'); return; }
  await enter(session);
}
async function enter(session) {
  $('who').textContent = session.user.email || ''; $('who').hidden = false; $('btn-out').hidden = false;
  const ok = await loadAll(true);
  if (!ok) return;
  show('app');
  await ensureMap(); map.resize(); renderMap();
}
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('login-msg'); msg.hidden = true;
  $('btn-login').disabled = true;
  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
    if (error) { msg.textContent = 'E-mail ou mot de passe incorrect.'; msg.className = 'msg err'; msg.hidden = false; return; }
    $('password').value = '';
    await enter(data.session);
  } catch (err) { msg.textContent = errText(err); msg.className = 'msg err'; msg.hidden = false; }
  finally { $('btn-login').disabled = false; }
});
$('btn-out').onclick = async () => {
  try { await supabase.auth.signOut(); } catch { /* ignore */ }
  location.reload();
};

/* ---------- data ---------- */
// returns false when this account is not allowed (the "denied" screen is shown)
async function loadAll(first) {
  const [r, z] = await Promise.all([supabase.rpc('admin_list_reports'), supabase.rpc('admin_list_blocked_areas')]);
  const error = r.error || z.error;
  if (error) {
    const t = errText(error);
    if (t === 'NOT_ADMIN') { $('denied-msg').textContent = "Ce compte n'est pas administrateur. Demande à l'équipe de l'ajouter."; show('denied'); return false; }
    if (first) { $('denied-msg').textContent = t; show('denied'); return false; }
    status(t, 'err'); return true;
  }
  reports = Array.isArray(r.data) ? r.data : []; zones = Array.isArray(z.data) ? z.data : [];
  renderLists(); if (map && mapReady) renderMap();
  return true;
}

/* ---------- map ---------- */
function ensureMap() {
  if (mapReady) return mapReady;
  map = new maplibregl.Map({
    container: 'map', style: STYLE,
    bounds: [[BBOX.w, BBOX.s], [BBOX.e, BBOX.n]], fitBoundsOptions: { padding: 30 },
    maxBounds: MAX_BOUNDS, minZoom: 11, maxZoom: 19, maxPitch: 0, pitchWithRotate: false, attributionControl: { compact: true }
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  if (import.meta.env.DEV) window.__adminMap = map;
  mapReady = new Promise((res) => map.on('load', () => {
    map.addSource('area', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'Polygon', coordinates: [VAUBAN_RING] } } });
    map.addLayer({ id: 'area-line', type: 'line', source: 'area', paint: { 'line-color': '#3d4a8a', 'line-width': 2, 'line-opacity': 0.6 } });
    map.addSource('zones', { type: 'geojson', data: emptyFC });
    map.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': '#e5484d', 'fill-opacity': 0.3 } });
    map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', paint: { 'line-color': '#c0272d', 'line-width': 2 } });
    map.addSource('reports', { type: 'geojson', data: emptyFC });
    map.addLayer({ id: 'reports-dot', type: 'circle', source: 'reports', paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 3, 16, 6, 19, 9],
      'circle-color': ['get', 'color'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5, 'circle-opacity': 0.92 } });
    map.addSource('draft', { type: 'geojson', data: emptyFC });
    map.addLayer({ id: 'draft-fill', type: 'fill', source: 'draft', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#e5484d', 'fill-opacity': 0.2 } });
    map.addLayer({ id: 'draft-line', type: 'line', source: 'draft', filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': '#c0272d', 'line-width': 2.5, 'line-dasharray': [2, 1.5] } });
    map.addLayer({ id: 'draft-pts', type: 'circle', source: 'draft', filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': 5.5, 'circle-color': '#fff', 'circle-stroke-color': '#c0272d', 'circle-stroke-width': 2.5 } });
    map.on('click', onMapClick);
    map.on('mouseenter', 'reports-dot', () => { if (!drawing) map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'reports-dot', () => { map.getCanvas().style.cursor = ''; });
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
  if (popup) popup.remove();
  const box = el('div', 'pop');
  box.append(el('h3', '', reportTitle(r)));
  if (r.kind === 'feedback' && r.category) box.append(el('p', '', 'Catégorie : ' + r.category));
  box.append(el('p', '', 'Envoyé le ' + fmtDate(r.created_at)));
  if (r.is_demo) box.append(el('p', '', 'Donnée de démonstration'));
  if (r.comment) box.append(el('p', 'cmt', '« ' + r.comment + ' »'));
  const b = el('button', 'btn danger', 'Supprimer'); b.type = 'button';
  b.onclick = () => deleteReport(r);
  box.append(b);
  popup = new maplibregl.Popup({ offset: 10, maxWidth: '260px' }).setLngLat([r.lng, r.lat]).setDOMContent(box).addTo(map);
}
async function deleteReport(r) {
  const ok = await confirmBox('Supprimer ce signalement pour de bon ?');
  if (!ok) return;
  if (popup) { popup.remove(); popup = null; }
  const { error } = await supabase.rpc('admin_delete_report', { p_kind: r.kind, p_id: r.id });
  if (error) { status(errText(error), 'err'); return; }
  status('Signalement supprimé.', 'ok');
  await loadAll(false);
}

/* ---------- lists ---------- */
function renderLists() {
  $('reports-count').textContent = `(${reports.length})`;
  const ul = $('reports'); ul.textContent = '';
  if (!reports.length) ul.append(el('li', 'empty', 'Aucun signalement.'));
  for (const r of reports.slice(0, shown)) {
    const li = el('li');
    const main = el('button', 'main'); main.type = 'button';
    const dot = el('i', 'dot'); dot.style.background = r.kind === 'obstacle' ? SPOT_COLOR : (SCORE_COLOR[r.score] || '#888');
    const t = el('span', 't'); t.append(dot, document.createTextNode(reportTitle(r)));
    main.append(t, el('span', 's', fmtDate(r.created_at) + (r.comment ? ' · ' + r.comment : '')));
    main.onclick = () => { if (map) { map.flyTo({ center: [r.lng, r.lat], zoom: Math.max(map.getZoom(), 17), duration: 500 }); openPopup(r); } };
    const del = el('button', 'btn small danger', 'Supprimer'); del.type = 'button'; del.onclick = () => deleteReport(r);
    li.append(main, del); ul.append(li);
  }
  $('btn-more').hidden = reports.length <= shown;

  $('zones-count').textContent = `(${zones.length})`;
  const zl = $('zones'); zl.textContent = '';
  if (!zones.length) zl.append(el('li', 'empty', 'Aucune zone interdite.'));
  for (const z of zones) {
    const li = el('li');
    const main = el('button', 'main'); main.type = 'button';
    main.append(el('span', 't', z.label || 'Zone sans nom'), el('span', 's', 'Ajoutée le ' + fmtDate(z.created_at)));
    main.onclick = () => flyToZone(z);
    const del = el('button', 'btn small danger', 'Supprimer'); del.type = 'button';
    del.onclick = async () => {
      if (!(await confirmBox(`Supprimer la zone « ${z.label || 'sans nom'} » ? Les gens pourront de nouveau signaler à cet endroit.`))) return;
      const { error } = await supabase.rpc('admin_delete_blocked_area', { p_id: z.id });
      if (error) { status(errText(error), 'err'); return; }
      status('Zone supprimée.', 'ok'); await loadAll(false);
    };
    li.append(main, del); zl.append(li);
  }
}
$('btn-more').onclick = () => { shown += PAGE; renderLists(); };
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
  $('pt-count').textContent = pts.length + (pts.length > 1 ? ' points' : ' point');
  $('btn-finish').disabled = pts.length < 3; $('btn-undo').disabled = pts.length === 0;
}
function setDrawing(on) {
  drawing = on; pts = [];
  $('draw-box').hidden = !on; $('btn-new-zone').hidden = on; $('draw-hint').hidden = !on;
  $('map').classList.toggle('drawing', on);
  if (on) { if (popup) { popup.remove(); popup = null; } $('zone-label').value = ''; $('zone-del').checked = true; status(''); $('map-wrap').scrollIntoView({ block: 'nearest' }); }
  renderDraft();
}
$('btn-new-zone').onclick = () => setDrawing(true);
$('btn-cancel').onclick = () => setDrawing(false);
$('btn-undo').onclick = () => { pts.pop(); renderDraft(); };
$('btn-finish').onclick = async () => {
  if (pts.length < 3) return;
  const label = $('zone-label').value.trim(), del = $('zone-del').checked;
  const geo = { type: 'Polygon', coordinates: [[...pts, pts[0]]] };
  const btn = $('btn-finish'); btn.disabled = true;
  const { data, error } = await supabase.rpc('admin_add_blocked_area', { p_geojson: geo, p_label: label, p_delete_inside: del });
  if (error) { btn.disabled = false; status(errText(error), 'err'); return; }
  setDrawing(false);
  const n = (data && data.deleted) || 0;
  status(del ? `Zone ajoutée. ${n} signalement${n > 1 ? 's' : ''} supprimé${n > 1 ? 's' : ''}.` : 'Zone ajoutée. Aucun signalement supprimé.', 'ok');
  await loadAll(false);
};

start().catch((e) => { show('denied'); $('denied-msg').textContent = errText(e); });
