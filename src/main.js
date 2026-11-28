import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { createClient } from '@supabase/supabase-js';
import './style.css';
import { T, DEFAULT_LANG, CATEGORY_FALLBACK } from './i18n.js';
import { VAUBAN_RING, BBOX, inVauban, snapInside, onlyInVauban } from './vauban.js';
import { addVaubanLayers, LAYER_KEYS, LAYER_DEFAULTS, BLDG_USES, BLDG_OTHER } from './layers.js';
import { initChat } from './chat.js';
import { initSearch } from './search.js';
import { initTour } from './tour.js';
import { cfg } from './config.js';
import { createLocalDb } from './localdb.js';
import { initSettings } from './settings.js';
import { EMOJI_PRESETS, EMOJI_GROUPS, emojiGroupItems, findEmoji, isAllowedEmoji, normEmoji } from './emoji-allow.js';

/* ---------- config ---------- */
const URL = cfg.supabaseUrl;                      // built-in values from .env (config.js)
const KEY = cfg.supabaseKey;
const CONSENT_VERSION = 'v5';                     // bump when the consent / privacy text changes
const CAMPUS = [3.045, 50.6335];                  // a point inside Vauban: where the map goes if you start a report while looking elsewhere
const FAR_FROM_FIX_M = 100;                       // pin further than this from the GPS fix = "remembered" report
const LOW_ACC_M = 100;                            // GPS fix less precise than this: ask the user to place the pin themselves
const TOD_START = { morning: 5, afternoon: 12, evening: 18, night: 22 };   // must match supabase/01_schema.sql
const MAX_PAST_DAYS = 365;                        // must match private.settings max_past_days
const MAX_ZOOM = 19;                              // street level, no further (every flyTo / fitBounds stays under this)
const MAX_BOUNDS = [[3.0, 50.585], [3.095, 50.68]];
const OBS_ZOOM = 0;                               // obstacles show at every zoom level (was 16)
const TAP_GUARD_MS = 350;                         // ignore the 2nd tap of a double-tap after a screen change

const $ = (id) => document.getElementById(id);
const configured = Boolean(URL && KEY);
const supabase = configured ? createClient(URL, KEY, { auth: { persistSession: true, autoRefreshToken: true } }) : null;

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }
};

/* ---------- data source: the Supabase server, or the local database (localdb.js) ---------- */
// No Supabase keys = the local database is used automatically. With keys, Settings has a switch (off by default).
let authReady = null;
const remoteDb = !supabase ? null : {
  local: false,
  rpc: (name, args) => supabase.rpc(name, args),
  async categories() {
    let { data, error } = await supabase.from('categories').select('code,label,label_fr,topic').order('sort_order');
    if (error) ({ data, error } = await supabase.from('categories').select('code,label,label_fr').order('sort_order'));   // database without topics yet
    return { data, error };
  },
  ensureSession() {
    if (!authReady) {
      authReady = (async () => {
        const { data: { session } } = await supabase.auth.getSession();
        if (session) return session;
        const { data, error } = await supabase.auth.signInAnonymously();
        if (error) throw new Error('AUTH');
        return data.session;
      })().catch((e) => { authReady = null; throw e; });
    }
    return authReady;
  }
};
let localDbInstance = null;
const getLocalDb = () => localDbInstance || (localDbInstance = createLocalDb({ store }));
let useLocal = !configured || store.get('source') === 'local';
const curDb = () => (useLocal ? getLocalDb() : remoteDb);
// "show only today's reports": one switch for whichever source is on. Off by default, remembered in this browser.
// (it used to be a local-database only switch stored as 'local-today': its value is carried over once)
if (store.get('today') === null && store.get('local-today') === '1') store.set('today', '1');
let todayMem = store.get('today') === '1';       // kept in memory too, in case storage is blocked
const todayOnly = () => todayMem;
const setTodayOnly = (on) => { todayMem = Boolean(on); store.set('today', todayMem ? '1' : '0'); };
let consentOk = store.get('consent') === CONSENT_VERSION;   // kept in memory too, in case storage is blocked

/* ---------- language (French by default) ---------- */
let lang = store.get('lang');
if (!T[lang]) lang = DEFAULT_LANG;

function t(key, vars) {
  let s = T[lang][key] ?? T.en[key] ?? key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
  if (lang === 'fr') {                              // French typography: non-breaking spaces
    s = s.replace(/ ([?!;])/g, ' $1').replace(/ ([:»])/g, ' $1').replace(/« /g, '« ').replace(/(\d) (m|h)\b/g, '$1 $2');
  }
  return s;
}

function applyStatic() {
  document.documentElement.lang = lang;
  document.documentElement.classList.remove('i18n-pending');
  document.title = t('title');
  document.querySelector('meta[name="description"]').setAttribute('content', t('meta.desc'));
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
  document.querySelectorAll('[data-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
}

function setLang(next) {
  if (!T[next] || next === lang) return;
  lang = next; store.set('lang', lang);
  applyStatic(); renderFormTopic(false); renderLegend(); renderPickHelp(); renderPosNote(); renderDetail(); renderInfoVersion(); setCtrlLabels(); setMsg(msgKey); syncDateField(); buildTimeSelects();
  chat.render(); tour.render(); renderSource(); settings.render();
}
document.querySelectorAll('[data-lang]').forEach((b) => { b.onclick = () => setLang(b.dataset.lang); });

/* ---------- dialogs: move focus in, give it back on close ---------- */
let lastFocus = null;
function openDialog(el) {
  lastFocus = document.activeElement; el.hidden = false;
  const h = el.querySelector('h2'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
}
function closeDialog(el, fallback) {
  el.hidden = true;
  const back = lastFocus && document.contains(lastFocus) && lastFocus.offsetParent !== null ? lastFocus : fallback;
  if (back) back.focus({ preventScroll: true });
}

/* ---------- topics: Safety and Crowd ---------- */
let topic = 'safety';                              // topic shown on the map
const FEEL = {                                     // word used for the average colour of a circle: 1 = red, 2 = yellow, 3 = green
  safety: ['unsafe', 'hard', 'good'],
  crowd:  ['crowded', 'busy', 'calm']
};
// Spots: only emojis from the allow-list (emoji-allow.js). Presets use the text key obs.<id>; the others show their English name (EN)
// or a French label when we have one, else the generic "Repère" (FR).
const emojiLabel = (x) => (x.id ? t('obs.' + x.id) : lang === 'fr' ? (x.fr || t('obs.generic')) : x.n);
const obstacleLabel = (emoji) => { const x = findEmoji(emoji); return x ? emojiLabel(x) : t('obs.custom.label'); };
const formTopic = () => (document.querySelector('input[name="topic"]:checked') || {}).value || topic;

/* ---------- categories (texts come from the database when available) ---------- */
let cats = CATEGORY_FALLBACK.map(([code, en, fr, tp]) => ({ code, en, fr, topic: tp }));
const catName = (code) => { const c = cats.find((x) => x.code === code); return c ? (lang === 'fr' ? (c.fr || c.en) : c.en) : code; };
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Safety: the items people notice (several allowed, picked in this order)
const checkedVals = (name) => [...document.querySelectorAll(`input[name="${name}"]:checked`)].map((e) => e.value);
let noticeOrder = [];                                                          // the codes in the order they were ticked: the first one is the category stored with the report
const noticed = () => { const on = new Set(checkedVals('problem')); return noticeOrder.filter((c) => on.has(c)); };
function renderCats() {
  const prev = new Set(checkedVals('problem'));
  $('cats').innerHTML = cats.filter((c) => c.topic === 'safety' && c.code !== 'good_place').map((c) =>
    `<label><input type="checkbox" name="problem" value="${esc(c.code)}"><span>${esc(catName(c.code))}</span></label>`).join('');
  noticeOrder = noticeOrder.filter((c) => prev.has(c));
  document.querySelectorAll('input[name="problem"]').forEach((el) => {
    el.checked = prev.has(el.value);
    el.addEventListener('change', () => { noticeOrder = noticeOrder.filter((c) => c !== el.value); if (el.checked) noticeOrder.push(el.value); });
  });
}
async function loadCategories() {
  const { data, error } = await curDb().categories();
  if (error || !data || !data.length) return;
  const byCode = new Map(cats.map((c) => [c.code, c]));                      // database texts win, built-in ones fill the gaps
  data.forEach((c) => { const old = byCode.get(c.code) || {}; byCode.set(c.code, { code: c.code, en: c.label, fr: c.label_fr || old.fr, topic: c.topic || old.topic || 'safety' }); });
  cats = [...byCode.values()];
  renderCats();
}

/* the form shows the questions of the chosen topic */
const emojiRadio = (x, on) => `<label><input type="radio" name="emoji" value="${x.e}"${on ? ' checked' : ''}><span class="emo" role="img" aria-label="${esc(emojiLabel(x))}" title="${esc(emojiLabel(x))}">${x.e}</span></label>`;
let moreOpen = false, pickedExtra = null, pickTab = EMOJI_GROUPS[0].id, pickQuery = '';   // pickedExtra: an emoji chosen in the picker (not one of the 16 presets)
const emoName = (x) => (lang === 'fr' && x.fr) || x.n;
const emoBtn = (x) => `<button type="button" data-e="${x.e}" aria-label="${esc(emoName(x))}" title="${esc(emoName(x))}">${x.e}</button>`;
let searchIndex = null;
function pickerItems() {                                                      // what the grid shows: the search results or the active tab
  const q = pickQuery.trim().toLowerCase();
  if (!q) return emojiGroupItems(pickTab);
  if (!searchIndex) searchIndex = EMOJI_GROUPS.flatMap((g) => emojiGroupItems(g.id));
  return searchIndex.filter((x) => x.n.toLowerCase().includes(q) || (x.fr && x.fr.toLowerCase().includes(q))).slice(0, 150);
}
function renderPickerGrid() {                                                 // only the open tab is drawn (at most ~220 buttons)
  const items = pickerItems();
  $('emo-grid').innerHTML = items.length ? items.map(emoBtn).join('') : `<p class="muted">${t('obs.none')}</p>`;
  $('emo-grid').scrollTop = 0;
  document.querySelectorAll('.emo-tab').forEach((b) => b.setAttribute('aria-selected', String(!pickQuery.trim() && b.dataset.tab === pickTab)));
}
function renderPicker() {
  const box = $('emojis-more');
  box.hidden = !moreOpen;
  if (!moreOpen) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="emo-tabs" role="tablist" aria-label="${esc(t('obs.tabs'))}">` + EMOJI_GROUPS.map((g) =>
    `<button type="button" role="tab" class="emo-tab" data-tab="${g.id}" aria-selected="false" aria-label="${esc(t('obs.tab.' + g.id))}" title="${esc(t('obs.tab.' + g.id))}">${g.icon}</button>`).join('') + '</div>' +
    `<input type="search" id="emo-search" class="emo-search" autocomplete="off" enterkeyhint="search" placeholder="${esc(t('obs.search'))}" aria-label="${esc(t('obs.search'))}" value="${esc(pickQuery)}">` +
    '<div id="emo-grid" class="emo-grid" role="group"></div>';
  box.querySelectorAll('.emo-tab').forEach((b) => { b.onclick = () => { pickTab = b.dataset.tab; pickQuery = ''; $('emo-search').value = ''; renderPickerGrid(); }; });
  $('emo-search').oninput = (e) => { pickQuery = e.target.value; renderPickerGrid(); };
  $('emo-grid').onclick = (e) => {
    const b = e.target.closest('button[data-e]'); if (!b) return;
    pickedExtra = findEmoji(b.dataset.e); moreOpen = false; pickQuery = '';
    document.querySelectorAll('input[name="emoji"]').forEach((x) => { x.checked = false; });
    renderEmojis();
    const r = [...document.querySelectorAll('input[name="emoji"]')].find((x) => x.checked); if (r) r.dispatchEvent(new Event('change', { bubbles: true }));
  };
  renderPickerGrid();
}
function renderEmojis() {
  const prev = val('emoji');
  if (prev && !EMOJI_PRESETS.some((x) => x.e === prev)) pickedExtra = findEmoji(prev) || pickedExtra;
  const lbl = t(moreOpen ? 'obs.less' : 'obs.more');
  const extra = pickedExtra && !EMOJI_PRESETS.some((x) => normEmoji(x.e) === normEmoji(pickedExtra.e)) ? pickedExtra : null;
  const want = prev || (extra && extra.e);
  $('emojis').innerHTML = EMOJI_PRESETS.map((x) => emojiRadio(x, x.e === want)).join('') + (extra ? emojiRadio(extra, extra.e === want) : '') +
    `<button type="button" class="emo plus" id="emoji-plus" aria-expanded="${moreOpen}" aria-controls="emojis-more" aria-label="${esc(lbl)}" title="${esc(lbl)}">${moreOpen ? '−' : '＋'}</button>`;
  $('emoji-plus').onclick = () => { moreOpen = !moreOpen; renderEmojis(); if (moreOpen) $('emojis-more').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); else $('emoji-plus').focus({ preventScroll: true }); };
  renderPicker();
}
/* ---------- 3-step slider: tap a stop, drag the thumb, or use the arrow keys (the radios inside do the keyboard work) ---------- */
function initSliders() {
  document.querySelectorAll('.s3').forEach((box) => {
    const inputs = [...box.querySelectorAll('input[type=radio]')];
    const stopAt = (x) => { const r = box.getBoundingClientRect(); return Math.max(0, Math.min(2, Math.floor(((x - r.left) / r.width) * 3))); };
    const pick = (i, focus) => { const el = inputs[i]; if (!el) return; if (!el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); } if (focus) el.focus({ preventScroll: true }); };
    let drag = false;
    box.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || locked()) return;
      drag = true; try { box.setPointerCapture(e.pointerId); } catch { /* old browsers */ }
      pick(stopAt(e.clientX), true); e.preventDefault();
    });
    box.addEventListener('pointermove', (e) => { if (drag) pick(stopAt(e.clientX), false); });
    const end = (e) => { drag = false; try { box.releasePointerCapture(e.pointerId); } catch { /* not captured */ } };
    box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
  });
}
function renderFormTopic(reset) {
  const tp = formTopic();
  $('sheet').dataset.topic = tp;
  $('safety-fields').hidden = tp !== 'safety'; $('crowd-fields').hidden = tp !== 'crowd'; $('obstacle-fields').hidden = tp !== 'obstacle';
  $('more').hidden = tp === 'obstacle';
  $('q-count').textContent = t(reportMode === 'later' ? 'crowd.count.q.later' : 'crowd.count.q.now');
  if (reset) {
    ['problem', 'feeling', 'modes', 'count', 'peak', 'emoji'].forEach((n) => document.querySelectorAll(`input[name="${n}"]`).forEach((e) => { e.checked = false; }));
    moreOpen = false; pickedExtra = null; pickQuery = ''; noticeOrder = [];
  }
  renderEmojis();
  renderCats();
}
document.querySelectorAll('input[name="topic"]').forEach((r) => { r.addEventListener('change', () => renderFormTopic(true)); });

/* ---------- map ---------- */
const map = new maplibregl.Map({
  container: 'map',
  style: `https://tiles.openfreemap.org/styles/liberty`,
  bounds: [[BBOX.w, BBOX.s], [BBOX.e, BBOX.n]],              // opens on the whole district
  fitBoundsOptions: { padding: { top: 130, bottom: 110, left: 14, right: 14 } },
  maxBounds: MAX_BOUNDS,              // you can look around Lille; only Vauban is active (the rest is grayed out)
  minZoom: 11, maxZoom: MAX_ZOOM,
  maxPitch: 0, pitchWithRotate: false, touchPitch: false,   // flat 2D: no tilting. Turning the map (drag with the right mouse button / Ctrl, two-finger twist, buttons) is always allowed
  attributionControl: false         // one small credits button of our own (below), instead of two
});
if (import.meta.env.DEV) window.__map = map;                  // handy in the browser console while developing (not in the live site)
map.addControl(new maplibregl.NavigationControl({ showCompass: false, visualizePitch: false }), 'bottom-right');
const PHONE = window.matchMedia('(max-width: 700px)');         // phones: no rotate buttons, the compass only shows when the map is turned or tilted

// One compact credits button ("i") with all the credits in one place. OpenStreetMap / OpenFreeMap / OpenMapTiles credits are required by their licences.
class CreditsControl {
  onAdd() {
    this.el = document.createElement('div'); this.el.className = 'maplibregl-ctrl credits-ctl';
    this.btn = document.createElement('button'); this.btn.type = 'button'; this.btn.className = 'credits-btn'; this.btn.setAttribute('aria-expanded', 'false'); this.btn.textContent = 'i';
    this.pop = document.createElement('div'); this.pop.className = 'credits-pop'; this.pop.hidden = true;
    this.pop.innerHTML = '<span>Vauban dataset: IGN BD TOPO · MEL</span> <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a> · '
      + '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> · <a href="https://openmaptiles.org" target="_blank" rel="noopener">© OpenMapTiles</a>';
    this.btn.onclick = () => { this.pop.hidden = !this.pop.hidden; this.btn.setAttribute('aria-expanded', String(!this.pop.hidden)); };
    this.close = () => { this.pop.hidden = true; this.btn.setAttribute('aria-expanded', 'false'); };
    map.on('movestart', this.close);
    this.el.append(this.pop, this.btn);
    return this.el;
  }
  onRemove() { map.off('movestart', this.close); this.el.remove(); }
}
map.addControl(new CreditsControl(), 'bottom-left');

// Compass with two rotate buttons. The red end of the needle always points north.
// Tap the compass to turn the map back to north (the 3D tilt stays). The arrows turn the map by 45 degrees.
const ROT_STEP = 45;
class CompassControl {
  onAdd(m) {
    this.map = m;
    this.el = document.createElement('div'); this.el.className = 'maplibregl-ctrl maplibregl-ctrl-group compass-group';
    const arrow = (flip) => `<svg viewBox="0 0 24 24" aria-hidden="true" style="${flip ? 'transform:scaleX(-1)' : ''}"><path d="M20 12a8 8 0 1 1-2.6-5.9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path d="M20.5 3.5v4.6h-4.6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    const mk = (cls, html, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.innerHTML = html; b.onclick = fn; this.el.appendChild(b); return b; };
    this.left = mk('ctrl-rot ctrl-rot-left', arrow(true), () => m.easeTo({ bearing: m.getBearing() + ROT_STEP, duration: 350 }));       // map turns counter-clockwise
    this.btn = mk('ctrl-compass', '<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" stroke-width="1.6" opacity=".35"/>'
      + '<g class="needle"><path d="M20 5 L25.5 20 L14.5 20 Z" fill="#e5484d"/><path d="M20 35 L25.5 20 L14.5 20 Z" fill="currentColor" opacity=".45"/></g>'
      + '<circle cx="20" cy="20" r="2" fill="#fff" stroke="currentColor" stroke-width="1"/></svg>', () => m.easeTo(PHONE.matches ? { bearing: 0, pitch: 0, duration: 500 } : { bearing: 0, duration: 500 }));
    this.right = mk('ctrl-rot ctrl-rot-right', arrow(false), () => m.easeTo({ bearing: m.getBearing() - ROT_STEP, duration: 350 }));    // map turns clockwise
    this.needle = this.btn.querySelector('.needle');
    this.sync = () => { this.needle.setAttribute('transform', `rotate(${-m.getBearing()} 20 20)`); this.el.classList.toggle('at-north', Math.abs(m.getBearing()) < 0.5 && m.getPitch() < 0.5); };   // CSS hides it on phones while at-north
    m.on('rotate', this.sync); m.on('pitch', this.sync); m.on('load', this.sync); this.sync();
    return this.el;
  }
  onRemove() { this.map.off('rotate', this.sync); this.el.remove(); }
}
map.addControl(new CompassControl(), 'bottom-right');
function setCtrlLabels() {
  const set = (sel, key) => { const el = document.querySelector(sel); if (el) { el.setAttribute('aria-label', t(key)); el.title = t(key); } };
  set('.maplibregl-ctrl-zoom-in', 'zoom.in'); set('.maplibregl-ctrl-zoom-out', 'zoom.out');
  set('.ctrl-compass', 'compass'); set('.ctrl-rot-left', 'rotate.left'); set('.ctrl-rot-right', 'rotate.right'); set('.credits-btn', 'attrib.toggle');
  map.getCanvas().setAttribute('aria-label', t('map.label'));
}

const emptyFC = { type: 'FeatureCollection', features: [] };
const maskColor = () => getComputedStyle(document.documentElement).getPropertyValue('--mask').trim() || '#dfe5ea';
function refreshMask() { if (map.getLayer('outside-mask')) map.setPaintProperty('outside-mask', 'fill-color', maskColor()); }
map.on('load', () => {
  if (map.getLayer('building-3d')) map.setLayoutProperty('building-3d', 'visibility', 'none');   // the base style draws buildings in relief: never (3D is only for Vauban)
  setCtrlLabels();
  // everything outside the district is covered, so only Vauban is visible
  map.addSource('area', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'Polygon', coordinates: [VAUBAN_RING] } } });
  map.addSource('outside', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'Polygon',
    coordinates: [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]], VAUBAN_RING] } } });
  map.addLayer({ id: 'outside-mask', type: 'fill', source: 'outside', paint: { 'fill-color': maskColor(), 'fill-opacity': 0.66 } });   // everything outside Vauban stays visible but grayed out
  map.addLayer({ id: 'area-line', type: 'line', source: 'area',
    paint: { 'line-color': '#3d4a8a', 'line-width': 2, 'line-opacity': 0.55 } });

  map.addSource('hot', { type: 'geojson', data: emptyFC, generateId: true });
  const ON = ['boolean', ['feature-state', 'on'], false], GROW = ['case', ON, 1.18, 1];   // hovered or selected circle: about 18% bigger
  const scoreColor = ['interpolate', ['linear'], ['get', 'avg_score'], 1, '#ff453a', 2, '#ffd60a', 3, '#30d158'];
  map.addLayer({ id: 'hot-halo', type: 'circle', source: 'hot',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['get', 'reports'], 3, ['*', 24, GROW], 15, ['*', 38, GROW], 60, ['*', 60, GROW]], 'circle-radius-transition': { duration: 150 }, 'circle-color': scoreColor, 'circle-opacity': 0.22, 'circle-blur': 0.7 } });
  map.addLayer({ id: 'hot-circles', type: 'circle', source: 'hot',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['get', 'reports'], 3, ['*', 12, GROW], 15, ['*', 20, GROW], 60, ['*', 34, GROW]],
      'circle-radius-transition': { duration: 150 },
      'circle-color': scoreColor,
      'circle-opacity': 0.95, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3
    } });
  map.addLayer({ id: 'hot-count', type: 'symbol', source: 'hot',
    layout: { 'text-field': ['to-string', ['get', 'reports']], 'text-size': 13, 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true },
    paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,.45)', 'text-halo-width': 1, 'text-opacity': ['case', ON, 0, 1], 'text-opacity-transition': { duration: 150 } } });
  // layout properties cannot follow feature-state, so the bigger number is a second label that fades in while the circle is on
  map.addLayer({ id: 'hot-count-on', type: 'symbol', source: 'hot',
    layout: { 'text-field': ['to-string', ['get', 'reports']], 'text-size': 15.5, 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true },
    paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,.45)', 'text-halo-width': 1, 'text-opacity': ['case', ON, 1, 0], 'text-opacity-transition': { duration: 150 } } });

  // forgiving tap target around each circle
  map.on('click', (e) => {
    if (phase !== 'idle') return;
    const r = 14, box = [[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]];
    const hit = map.queryRenderedFeatures(box, { layers: ['hot-circles'] });
    if (hit.length) { showDetail(hit[0].properties); markHot('sel', hit[0].id); } else hideDetail();
  });
  map.on('mouseenter', 'hot-circles', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mousemove', 'hot-circles', (e) => { if (e.features && e.features.length) markHot('hov', e.features[0].id); });
  map.on('mouseleave', 'hot-circles', () => { map.getCanvas().style.cursor = ''; markHot('hov', null); });
  loadHotspots();
  // the team's QGIS data: flat in 2D, 3D with the design rules when the experimental view is on
  addVaubanLayers(map).then((ctl) => { layerCtl = ctl; applyLayers(); }).catch((e) => console.warn('Vauban layers', e));
});

let areaCount = null;
function renderCount() {
  const obs = topic === 'obstacle';
  $('count').textContent = areaCount === null ? '' : areaCount === 0 ? t('count.none')
    : t(areaCount === 1 ? (obs ? 'count.obs.one' : 'count.areas.one') : (obs ? 'count.obs.many' : 'count.areas.many'), { n: areaCount });
}
function renderLegend() {
  const obs = topic === 'obstacle';
  document.querySelector('.lg-dots').hidden = obs; $('lg-hint').hidden = !obs;
  if (obs) { $('lg-hint').textContent = map.getZoom() >= OBS_ZOOM ? '' : t('legend.zoom'); $('lg-hint').hidden = map.getZoom() >= OBS_ZOOM; }
  else {
    const keys = topic === 'crowd' ? ['legend.crowded', 'legend.busy', 'legend.calm'] : ['legend.unsafe', 'legend.hard', 'legend.good'];
    $('lg-bad').textContent = t(keys[0]); $('lg-warn').textContent = t(keys[1]); $('lg-good').textContent = t(keys[2]);
  }
  renderCount(); renderLegendPop();
}
/* ---- obstacles: emoji markers, shown from zoom 16 ---- */
let obsMarkers = [];
function clearObstacles() { obsMarkers.forEach((m) => m.remove()); obsMarkers = []; }
function updateObsZoom() {
  document.body.classList.toggle('obs-zoom', topic === 'obstacle' && map.getZoom() >= OBS_ZOOM);
  if (topic === 'obstacle') renderLegend();
}
map.on('zoom', updateObsZoom);
function drawObstacles(fc) {
  clearObstacles();
  const slot = new Map();                                                  // several emoji on the same spot sit side by side
  fc.features.forEach((f) => {
    const [lng, lat] = f.geometry.coordinates, key = lng.toFixed(5) + ',' + lat.toFixed(5), k = slot.get(key) || 0; slot.set(key, k + 1);
    const el = document.createElement('button'); el.type = 'button'; el.className = 'obs-marker';
    const label = obstacleLabel(f.properties.emoji); el.setAttribute('aria-label', label); el.title = label;
    el.textContent = f.properties.emoji;
    if (f.properties.reports > 1) { const n = document.createElement('span'); n.className = 'n'; n.textContent = f.properties.reports; el.appendChild(n); }
    el.onclick = (e) => { e.stopPropagation(); showDetail(f.properties); obsMarkers.forEach((m) => m.getElement().firstChild.classList.remove('sel')); el.classList.add('sel'); };
    // MapLibre places the marker with a CSS transform on its element: the hover/selected `scale` goes on the inner button,
    // else it would also scale that translate and push the emoji away from its spot
    const pin = document.createElement('div'); pin.className = 'obs-pin'; pin.appendChild(el);
    obsMarkers.push(new maplibregl.Marker({ element: pin, offset: [k * 40, 0] }).setLngLat([lng, lat]).addTo(map));
  });
  updateObsZoom();
}
let srcSeq = 0;                                     // changes with the data source: late answers from the old one are dropped
// get_hotspots / get_obstacles with the today switch (p_today). A database that has not run supabase/09_today_param.sql
// does not know that parameter: ask again the old way, show everything, and say so once in the console.
let noTodayParam = false;
const missingFn = (e) => e && (e.code === 'PGRST202' || e.code === '42883' || /could not find the function/i.test(e.message || ''));
async function rpcMap(name, args = {}) {
  if (useLocal) return curDb().rpc(name, { ...args, p_today: todayOnly() });
  if (noTodayParam) return curDb().rpc(name, args);
  const r = await curDb().rpc(name, { ...args, p_today: todayOnly() });
  if (!missingFn(r.error)) return r;
  if (!noTodayParam) { noTodayParam = true; console.warn('The database has no p_today parameter yet (run supabase/09_today_param.sql). "Today only" is ignored.'); }   // two loads can fail together: warn once
  return curDb().rpc(name, args);
}
async function loadObstacles() {
  const seq = srcSeq;
  const { data, error } = await rpcMap('get_obstacles');
  if (topic !== 'obstacle' || seq !== srcSeq) return;
  if (error) { console.warn('obstacles', error.message); areaCount = null; renderCount(); return; }
  const fc = onlyInVauban(data);                    // never show anything outside Vauban, whatever the source returns
  drawObstacles(fc); areaCount = fc.features.length; renderCount();
}
async function loadHotspots() {
  if (!map.getSource('hot')) return;
  if (topic === 'obstacle') return loadObstacles();
  const asked = topic, seq = srcSeq;
  let { data, error } = await rpcMap('get_hotspots', { p_topic: asked });
  if (error && asked === 'safety') ({ data, error } = await rpcMap('get_hotspots'));   // database without topics yet
  if (asked !== topic || seq !== srcSeq) return;                                                               // the person switched topic meanwhile
  if (error) { console.warn('hotspots', error.message); areaCount = null; renderCount(); return; }
  const fc = onlyInVauban(data);
  hotMark.hov = hotMark.sel = null; markHot.prev = [];      // new data = new ids
  map.getSource('hot').setData(fc);
  areaCount = fc.features.length; renderCount();
}
function setTopic(next) {
  if (next === topic) return;
  topic = next; hideDetail(); document.body.dataset.topic = topic;
  document.querySelectorAll('[data-topic]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.topic === topic)));
  if (map.getSource('hot')) map.getSource('hot').setData(emptyFC);
  clearObstacles(); updateObsZoom();
  areaCount = null; renderLegend(); loadHotspots();
}
document.querySelectorAll('[data-topic]').forEach((b) => { b.onclick = () => setTopic(b.dataset.topic); });
setInterval(() => { if (!document.hidden) loadHotspots(); }, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadHotspots(); });

let detailProps = null;
function renderDetail() {
  const d = $('detail');
  if (!detailProps) { d.hidden = true; return; }
  const p = detailProps, avg = Number(p.avg_score), n = Number(p.reports);
  if (p.emoji) {                                                            // an obstacle
    d.setAttribute('aria-label', t('detail.label'));
    d.innerHTML = `<div><button class="det-x" type="button" id="det-close" aria-label="${t('detail.close')}"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button><b><span class="big" aria-hidden="true">${esc(p.emoji)}</span>${esc(obstacleLabel(p.emoji))}</b>` +
      `<span>${t(n === 1 ? 'detail.reports.one' : 'detail.reports.many', { n })}</span>` +
      `</div>`;
    d.hidden = false; $('det-close').onclick = hideDetail; return;
  }
  const f = (avg < 1.67 ? 0 : avg < 2.34 ? 1 : 2), word = FEEL[topic][f];
  let lines;
  if (topic === 'crowd') {
    lines = `<span>${t('detail.crowd', { f: t('detail.feel.' + word) })}</span>`;
  } else {
    const topicLine = ['good_place', 'crowd_calm'].includes(p.top_category) ? t('detail.topic.none') : t('detail.topic', { c: esc(catName(p.top_category)) });
    lines = `<span>${topicLine}</span><span>${t('detail.feel', { f: t('detail.feel.' + word) })}</span>`;
  }
  d.setAttribute('aria-label', t('detail.label'));
  d.innerHTML = `<div><button class="det-x" type="button" id="det-close" aria-label="${t('detail.close')}"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button><b>${t(n === 1 ? 'detail.reports.one' : 'detail.reports.many', { n })}</b>${lines}` +
    `${commentsHtml(p)}</div>`;
  d.hidden = false;
  $('det-close').onclick = hideDetail;
}
// comments the team approved; the database only sends them for areas that pass the privacy rule
function commentsHtml(p) {
  let list = p.comments;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = []; } }   // map features carry nested values as text
  list = [...new Set((Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && x.trim()))].slice(0, 3);
  if (!list.length) return '';
  return `<div class="cms"><span class="cms-h">${t('detail.comments')}</span>${list.map((c) => `<q>${esc(c)}</q>`).join('')}</div>`;
}
// big circle = hovered (desktop) or selected (its detail card is open): one feature-state change each, no source reload
const hotMark = { hov: null, sel: null };
function markHot(kind, id) {
  if (hotMark[kind] === id) return;
  hotMark[kind] = id;
  if (!map.getSource('hot')) return;
  const on = new Set([hotMark.hov, hotMark.sel]);
  (markHot.prev || []).forEach((i) => { if (i != null && !on.has(i)) map.setFeatureState({ source: 'hot', id: i }, { on: false }); });
  on.forEach((i) => { if (i != null) map.setFeatureState({ source: 'hot', id: i }, { on: true }); });
  markHot.prev = [...on];
}
function showDetail(p) { detailProps = p; renderDetail(); }
function hideDetail() { markHot('sel', null); obsMarkers.forEach((m) => m.getElement().firstChild.classList.remove('sel')); detailProps = null; $('detail').hidden = true; }

/* 3D view: the cube button next to the topics. Off on every visit; the map opens flat. */
let view3d = false;
function set3d(on) {
  view3d = on; $('btn-3d').setAttribute('aria-pressed', String(on));
  applyLayers(); renderLegendPop();
  map.setMaxPitch(on ? 70 : 0);
  map.touchPitch[on ? 'enable' : 'disable']();                         // tilting only in the 3D view; turning is always on
  map.easeTo({ pitch: on ? 60 : 0, bearing: on ? -20 : 0, zoom: on ? Math.max(map.getZoom(), 17) : map.getZoom(), duration: 700 });
}

/* which data layers are shown (Layers button), remembered on this phone. All on by default. */
let layerCtl = null;
let layerOn = { ...LAYER_DEFAULTS };
try { Object.assign(layerOn, JSON.parse(store.get('layers') || '{}')); } catch { /* keep defaults */ }
function applyLayers() { if (layerCtl) layerCtl.apply(layerOn, view3d); }
document.querySelectorAll('input[data-layer]').forEach((el) => {
  el.checked = layerOn[el.dataset.layer] !== false;
  el.addEventListener('change', () => { layerOn[el.dataset.layer] = el.checked; store.set('layers', JSON.stringify(layerOn)); applyLayers(); renderLegendPop(); });
});
const layersPop = $('layers-pop'), layersBtn = $('btn-layers');
function placeLayers() {
  const r = layersBtn.getBoundingClientRect(), w = Math.min(320, window.innerWidth - 24);
  layersPop.style.width = w + 'px';
  layersPop.style.left = Math.max(12, Math.min(r.left, window.innerWidth - w - 12)) + 'px';
  layersPop.style.top = (r.bottom + 8) + 'px';
  layersPop.style.maxHeight = Math.max(200, window.innerHeight - r.bottom - 20) + 'px';
}
function openLayers() { hideDetail(); closeLegend(false); layersPop.hidden = false; layersBtn.setAttribute('aria-expanded', 'true'); placeLayers(); $('layers-close').focus({ preventScroll: true }); }
function closeLayers(refocus) { if (layersPop.hidden) return; layersPop.hidden = true; layersBtn.setAttribute('aria-expanded', 'false'); if (refocus) layersBtn.focus({ preventScroll: true }); }
layersBtn.onclick = () => (layersPop.hidden ? openLayers() : closeLayers(true));
$('layers-close').onclick = () => closeLayers(true);
document.addEventListener('pointerdown', (e) => { if (!layersPop.hidden && !layersPop.contains(e.target) && !layersBtn.contains(e.target)) closeLayers(false); }, true);
window.addEventListener('resize', () => { if (!layersPop.hidden) placeLayers(); });
/* map legend: the legend pill opens a compact popover under it (same family as the layers one; only one open at a time) */
const legendPop = $('legend-pop'), legendBtn = $('legend');
const USE_KEYS = ['use.home', 'use.shop', 'use.industry', 'use.religious', 'use.sport', 'use.annex'];   // same order as BLDG_USES
$('lgp-uses').innerHTML = [...BLDG_USES.map(([, c], i) => [c, USE_KEYS[i]]), [BLDG_OTHER, 'use.other']]
  .map(([c, k]) => `<span class="lgp-item"><span class="lgx-sw use" style="background:${c}" aria-hidden="true"></span><span data-i18n="${k}"></span></span>`).join('');
function renderLegendPop() {
  const obs = topic === 'obstacle';
  $('lgp-dots').hidden = obs; $('lgp-note').hidden = obs; $('lgp-obs').hidden = !obs;
  if (!obs) { $('lgp-bad').textContent = $('lg-bad').textContent; $('lgp-warn').textContent = $('lg-warn').textContent; $('lgp-good').textContent = $('lg-good').textContent; }
  legendPop.querySelectorAll('[data-layer]').forEach((el) => { el.hidden = layerOn[el.dataset.layer] === false; });
  $('lgp-3d').hidden = layerOn.buildings === false;
  $('lgp-uses').hidden = !view3d; $('lgp-3d-off').hidden = view3d;
  if (!legendPop.hidden) placeLegend();
}
function placeLegend() {
  const r = legendBtn.getBoundingClientRect(), phone = window.innerWidth <= 700, w = phone ? window.innerWidth - 76 : Math.min(340, window.innerWidth - 24);   // phone: same width as the pill, so the 3D and layers buttons stay reachable
  const top = r.bottom + 8, rep = $('btn-report'), repTop = rep.hidden ? window.innerHeight : rep.getBoundingClientRect().top;
  legendPop.style.width = w + 'px';
  legendPop.style.left = (phone ? 12 : Math.max(12, Math.min(r.left, window.innerWidth - w - 12))) + 'px';
  legendPop.style.top = top + 'px';
  legendPop.style.maxHeight = Math.max(160, Math.min(window.innerHeight * 0.55, repTop - top - 12)) + 'px';
}
function openLegend() { hideDetail(); closeLayers(false); legendPop.hidden = false; legendBtn.setAttribute('aria-expanded', 'true'); renderLegendPop(); placeLegend(); $('legend-close').focus({ preventScroll: true }); }
function closeLegend(refocus) { if (legendPop.hidden) return; legendPop.hidden = true; legendBtn.setAttribute('aria-expanded', 'false'); if (refocus) legendBtn.focus({ preventScroll: true }); }
function closePops() { closeLayers(false); closeLegend(false); }
legendBtn.onclick = () => (legendPop.hidden ? openLegend() : closeLegend(true));
$('legend-close').onclick = () => closeLegend(true);
document.addEventListener('pointerdown', (e) => { if (!legendPop.hidden && !legendPop.contains(e.target) && !legendBtn.contains(e.target)) closeLegend(false); }, true);
window.addEventListener('resize', () => { if (!legendPop.hidden) placeLegend(); });
$('btn-settings').onclick = () => { closePops(); settings.render(); openDialog($('settings')); };
$('s-close').onclick = () => closeDialog($('settings'), $('btn-settings'));
$('btn-3d').onclick = () => set3d(!view3d);
// phones: language, "About" and the tour live in Settings (the top bar only keeps the logo, search, assistant and settings)
$('set-info').onclick = () => { closeDialog($('settings'), $('btn-settings')); openDialog($('info')); };
$('set-tour').onclick = () => { closeDialog($('settings'), $('btn-settings')); tour.start(); };

/* ---------- toast ---------- */
let toastTimer;
function toast(msg) {
  const el = $('toast'); el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
}

/* ---------- consent + info ---------- */
function renderInfoVersion() { $('info-version').textContent = t('info.version', { v: CONSENT_VERSION }); }
function syncConsent() { $('c-go').disabled = !($('c-age').checked && $('c-ok').checked); }
$('c-age').onchange = syncConsent; $('c-ok').onchange = syncConsent;
$('c-go').onclick = () => { consentOk = true; store.set('consent', CONSENT_VERSION); closeDialog($('consent'), $('btn-report')); tour.offer(); };
$('c-more').onclick = () => openDialog($('info'));
$('btn-info').onclick = () => openDialog($('info'));
$('i-close').onclick = () => closeDialog($('info'), $('btn-info'));
$('i-tour').onclick = () => { closeDialog($('info'), $('btn-info')); tour.start(); };
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!legendPop.hidden) closeLegend(true);
  else if (!layersPop.hidden) closeLayers(true);
  else if (!$('info').hidden) closeDialog($('info'), $('btn-info'));
  else if (!$('settings').hidden) closeDialog($('settings'), $('btn-settings'));
  else if (phase === 'form') { if (!sending) closeForm(true); }
  else if (phase !== 'idle') setPhase('idle');
});

/* ---------- anonymous sign-in: only when a report is sent, never just for opening the app (see remoteDb.ensureSession) ---------- */
const ensureSession = () => curDb().ensureSession();

/* ---------- report flow:  idle → mode → pick → form → idle ---------- */
let phase = 'idle';          // 'idle' | 'mode' | 'pick' | 'form'
let phaseAt = 0;
let reportMode = null;       // 'now' (here, GPS, time automatic) | 'later' (remembered place, ask when)
let fix = null;              // last GPS fix {lng, lat, acc}
let fixState = null;         // null | 'ok' | 'outside' | 'fail'
let locating = false;
let locateSeq = 0;
let chosen = null;           // {lat, lng}
let sending = false;
let pickHelp = { key: 'pick.later', vars: null };

const locked = () => performance.now() - phaseAt < TAP_GUARD_MS;
const inBox = inVauban;                           // is the point inside the district?
function metres(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function setPhase(p) {
  phase = p; phaseAt = performance.now();
  outsidePin = false; savedHelp = null; $('crosshair').classList.remove('outside');
  document.body.dataset.phase = p;
  $('btn-report').hidden = p !== 'idle';
  $('modebar').hidden = p !== 'mode';
  $('pickbar').hidden = p !== 'pick';
  $('crosshair').hidden = p !== 'pick';
  $('sheet').hidden = p !== 'form';
  $('btn-settings').disabled = p !== 'idle';
  $('btn-chat').disabled = p !== 'idle';
  if (p !== 'idle') { hideDetail(); $('toast').hidden = true; chat.close(); closePops(); }
  if (p === 'idle') {
    reportMode = null; fix = null; fixState = null; locating = false; locateSeq++; chosen = null;
    $('form').reset(); $('more').open = false; setMsg(null); noticeOrder = []; pickedExtra = null; moreOpen = false; pickQuery = ''; renderEmojis();
  }
  const focusEl = { idle: $('btn-report'), mode: $('mode-title'), pick: $('pick-help') }[p];
  if (focusEl && p !== 'idle') { focusEl.tabIndex = -1; focusEl.focus({ preventScroll: true }); }
}
function setPickHelp(key, vars = null) { pickHelp = { key, vars }; renderPickHelp(); }
function renderPickHelp() { $('pick-help').textContent = t(pickHelp.key, pickHelp.vars); }
let outsidePin = false, savedHelp = null;
function syncNext() { $('btn-pick-ok').disabled = locating || outsidePin; }
// while the pin is placed: if it is outside Vauban, say so at once, gray the pin and block "Next" (the database refuses it too)
function checkPin() {
  if (phase !== 'pick') return;
  const c = map.getCenter(), out = !inVauban(c.lng, c.lat);
  if (out === outsidePin) return;
  outsidePin = out; $('crosshair').classList.toggle('outside', out);
  if (out) { if (!/outside/.test(pickHelp.key)) { savedHelp = { ...pickHelp }; setPickHelp('pick.outside'); } }
  else if (savedHelp) { setPickHelp(savedHelp.key, savedHelp.vars); savedHelp = null; }
  syncNext();
}
map.on('move', checkPin);

// glow while a finger or pen holds the button (style.css: #btn-report.held); a short tap still goes through to onclick
{
  const b = $('btn-report'), hold = (on) => b.classList.toggle('held', on);
  b.addEventListener('pointerdown', () => hold(true));
  ['pointerup', 'pointercancel', 'pointerleave', 'blur'].forEach((ev) => b.addEventListener(ev, () => hold(false)));
}
$('btn-report').onclick = () => {
  if (!consentOk) { openDialog($('consent')); return; }
  setPhase('mode');
};
$('mode-cancel').onclick = () => setPhase('idle');
$('mode-now').onclick = () => { if (!locked()) startPick('now'); };
$('mode-later').onclick = () => { if (!locked()) startPick('later'); };
$('btn-pick-cancel').onclick = () => setPhase('idle');
$('btn-pick-switch').onclick = () => startPick(reportMode === 'now' ? 'later' : 'now');
$('btn-gps').onclick = () => locate();

function startPick(mode) {
  reportMode = mode; setPhase('pick');
  if (view3d) set3d(false);
  if (mode === 'later') { const c = map.getCenter(); if (!inVauban(c.lng, c.lat)) map.easeTo({ center: CAMPUS, zoom: Math.max(map.getZoom(), 16), duration: 600 }); }   // looking elsewhere: bring the map back to Vauban
  $('btn-gps').hidden = mode !== 'now';
  if (mode === 'now') locate(); else { locateSeq++; locating = false; syncNext(); setPickHelp('pick.later'); }
}

function locate() {
  const my = ++locateSeq;
  if (!navigator.geolocation) { fixState = 'fail'; setPickHelp('pick.now.unsupported'); return; }
  locating = true; fix = null; fixState = null; setPickHelp('pick.now.finding'); syncNext();
  const stale = () => my !== locateSeq || phase !== 'pick' || reportMode !== 'now';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      if (stale()) return;
      locating = false; syncNext();
      const { longitude: gLng, latitude: gLat, accuracy: acc } = pos.coords;
      // allow for GPS error near the boundary: a fix just outside the line is put on the closest point inside
      const p = snapInside(gLng, gLat, acc);
      if (!p) { fixState = 'outside'; setPickHelp('pick.now.outside'); return; }
      const { lng, lat } = p;
      fix = { lng, lat, acc: p.snapped ? Math.max(acc, 30) : acc }; fixState = 'ok';
      map.flyTo({ center: [lng, lat], zoom: Math.min(17.5, MAX_ZOOM), duration: 600 });
      if (p.snapped) setPickHelp('pick.now.edge');
      else setPickHelp(acc > LOW_ACC_M ? 'pick.now.lowacc' : 'pick.now.found', { m: Math.round(acc) });
    },
    (err) => {
      if (stale()) return;
      locating = false; syncNext(); fixState = 'fail';
      setPickHelp(err && err.code === 1 ? 'pick.now.denied' : 'pick.now.fail');   // code 1 = the browser/OS blocks location for this site
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 5000 }
  );
}
const settled = () => (map.isMoving() ? new Promise((res) => map.once('moveend', res)) : Promise.resolve());

$('btn-pick-ok').onclick = async () => {
  if (locked() || (reportMode === 'now' && locating)) return;
  await settled();
  if (phase !== 'pick') return;
  const c = map.getCenter();
  if (!inBox(c.lng, c.lat)) { setPickHelp('pick.outside'); return; }
  if (reportMode === 'now') {
    if (!fix) { setPickHelp(fixState === 'outside' ? 'pick.now.outside' : 'pick.now.fail'); return; }
    const d = metres(fix, { lat: c.lat, lng: c.lng });
    if (d > Math.max(FAR_FROM_FIX_M, fix.acc)) {             // not really "here": ask when it happened instead
      reportMode = 'later'; $('btn-gps').hidden = true; setPickHelp('pick.now.far'); return;
    }
    if (fix.acc > LOW_ACC_M && d < 15) { setPickHelp('pick.now.lowacc', { m: Math.round(fix.acc) }); return; }
  }
  chosen = { lat: c.lat, lng: c.lng };
  openForm();
};

/* ---------- form ---------- */
const parisParts = (d) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
};
const addDays = (ymd, n) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const val = (name) => (document.querySelector(`input[name="${name}"]:checked`) || {}).value || null;
const fieldsetOf = (name) => document.querySelector(`input[name="${name}"]`).closest('fieldset');

let msgKey = null;
function setMsg(key) { msgKey = key; $('form-msg').textContent = key ? t(key) : ''; }
function renderPosNote() {
  $('pos-note').textContent = chosen ? t('form.pos', { lat: chosen.lat.toFixed(5), lng: chosen.lng.toFixed(5) }) : '';
}
function prettyDate(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat(lang, { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(Date.UTC(y, m - 1, d)));
}
function syncDateField() {
  $('date-wrap').hidden = val('day') !== 'other';
  const v = $('when-date').value;
  $('date-pretty').textContent = /^\d{4}-\d{2}-\d{2}$/.test(v) ? '✓ ' + prettyDate(v) : '';
}
document.querySelectorAll('input[name="day"]').forEach((r) => { r.onchange = syncDateField; });
// the time field only exists when "Exact time" is the chosen answer
function syncTimeField() {
  const exact = val('tod') === 'exact';
  $('time-wrap').hidden = !exact; $('tod-hint').hidden = exact;
}
document.querySelectorAll('input[name="tod"]').forEach((r) => { r.addEventListener('change', syncTimeField); });

// exact time = three dropdowns: hour, minutes and (English only) AM/PM. French uses the 24-hour clock.
function timeVal() {
  const h = $('t-hour').value, m = $('t-min').value;
  if (h === '' || m === '') return '';
  let hh = Number(h);
  if (lang === 'en') { const p = $('t-ampm').value; if (!p) return ''; hh = (hh % 12) + (p === 'pm' ? 12 : 0); }
  return String(hh).padStart(2, '0') + ':' + m;
}
function buildTimeSelects() {
  const keep = timeVal(), en = lang === 'en', pad = (n) => String(n).padStart(2, '0');
  const opt = (v, l) => `<option value="${v}">${l}</option>`;
  const hours = en ? Array.from({ length: 12 }, (_, i) => opt(i + 1, i + 1)) : Array.from({ length: 24 }, (_, i) => opt(i, pad(i)));
  $('t-hour').innerHTML = opt('', '--') + hours.join('');
  $('t-min').innerHTML = opt('', '--') + Array.from({ length: 60 }, (_, i) => opt(pad(i), pad(i))).join('');
  $('t-ampm').innerHTML = opt('', 'AM/PM') + opt('am', 'AM') + opt('pm', 'PM');
  $('ampm-wrap').hidden = !en;
  if (keep) {
    const [hh, mm] = keep.split(':').map(Number);
    $('t-hour').value = String(en ? (hh % 12) || 12 : hh); $('t-min').value = pad(mm); $('t-ampm').value = hh >= 12 ? 'pm' : 'am';
  }
}
// picking or typing a date selects "another date" by itself, and shows the chosen day in words
['input', 'change'].forEach((ev) => $('when-date').addEventListener(ev, () => {
  if ($('when-date').value) { const o = document.querySelector('input[name="day"][value="other"]'); if (o) o.checked = true; }
  syncDateField();
}));

function openForm() {
  const later = reportMode === 'later';
  $('when-block').hidden = !later; $('now-badge').hidden = later;
  if (later) {
    const today = parisParts(new Date()).date;
    $('when-date').max = today; $('when-date').min = addDays(today, -(MAX_PAST_DAYS - 1));
  }
  if (!document.querySelector('input[name="topic"]:checked')) document.querySelector(`input[name="topic"][value="${topic}"]`).checked = true;
  renderFormTopic(false);
  syncDateField(); syncTimeField(); renderPosNote(); setPhase('form');
  const h = $('sheet-title'); h.tabIndex = -1; $('sheet-body').scrollTop = 0; h.focus({ preventScroll: true });
}
// Back: the same mode, the pin where it was, the answers kept, no new GPS request
function closeForm(backToPick) {
  if (!backToPick) { setPhase('idle'); return; }
  const mode = reportMode, keep = chosen;
  setPhase('pick'); reportMode = mode; chosen = keep;
  $('btn-gps').hidden = mode !== 'now';
  if (chosen) map.jumpTo({ center: [chosen.lng, chosen.lat] });
  if (mode === 'now') setPickHelp(fix ? (fix.acc > LOW_ACC_M ? 'pick.now.lowacc' : 'pick.now.found') : 'pick.now.fail', fix ? { m: Math.round(fix.acc) } : null);
  else setPickHelp('pick.later');
  syncNext();
}
$('btn-form-back').onclick = () => { if (!sending) closeForm(true); };
// an old error message goes away as soon as the person changes an answer
$('form').addEventListener('change', () => { if (msgKey) setMsg(null); document.querySelectorAll('fieldset.invalid').forEach((f) => f.classList.remove('invalid')); });
$('sheet').addEventListener('click', (e) => { if (locked()) { e.preventDefault(); e.stopPropagation(); } }, true);

function errorKey(m = '') {
  return /NOBACKEND/.test(m) ? 'err.nobackend' : /^AUTH$/.test(m) ? 'err.auth'
    : /outside the Vauban/i.test(m) ? 'err.outside'
    : /Too many/i.test(m) ? 'err.toomany'
    : /Not signed in|permission denied|JWT/i.test(m) ? 'err.session'
    : /in the future/i.test(m) ? 'err.future'
    : /too long ago/i.test(m) ? 'err.past'
    : /say when/i.test(m) ? 'err.when'
    : /Consent required/i.test(m) ? 'err.consent'
    : /Invalid emoji/i.test(m) ? 'val.emoji.bad'
    : /PGRST202|schema cache|Could not find the function/i.test(m) ? 'err.outdated'
    : 'err.generic';
}

function whenPayload() {
  // returns { date, tod } or { error: i18n key, field: input name }
  const day = val('day'), tod = val('tod'), time = timeVal(), today = parisParts(new Date());
  if (!day) return { error: 'val.when.day', field: 'day' };
  let date;
  if (day === 'today') date = today.date;
  else if (day === 'yesterday') date = addDays(today.date, -1);
  else {
    const input = $('when-date');
    date = input.value;
    if (input.validity.badInput) return { error: 'val.when.incomplete', field: 'day', focus: input };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'val.when.date', field: 'day', focus: input };
    if (date < addDays(today.date, -(MAX_PAST_DAYS - 1))) return { error: 'err.past', field: 'day' };
  }
  if (!tod) return { error: 'val.when.tod', field: 'tod' };
  if (tod === 'exact') {                                       // an exact time was chosen
    const input = $('t-hour');
    if (!time && ['t-hour', 't-min', 't-ampm'].some((id) => $(id).value)) return { error: 'val.time.incomplete', field: 'tod', focus: input };
    if (!/^\d{2}:\d{2}$/.test(time)) return { error: 'val.when.time', field: 'tod', focus: input };
    const [hh, mm] = time.split(':').map(Number);
    if (date > today.date || (date === today.date && (hh > today.hour || (hh === today.hour && mm > today.minute)))) return { error: 'err.future', field: 'tod', focus: input };
    return { date, time };
  }
  // a period that has already started is fine ("this morning at 06:30"); one that has not started is the future
  if (date > today.date || (date === today.date && TOD_START[tod] > today.hour)) return { error: 'err.future', field: 'tod' };
  return { date, tod };
}

function invalid(field, key, focusEl) {
  const fs = fieldsetOf(field); fs.classList.add('invalid'); setMsg(key);
  fs.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const first = focusEl || fs.querySelector('input'); if (first) first.focus({ preventScroll: true });
}

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (sending) return;
  document.querySelectorAll('fieldset.invalid').forEach((f) => f.classList.remove('invalid'));
  setMsg(null);
  const later = reportMode === 'later';
  let w = null;
  if (later) { w = whenPayload(); if (w.error) { invalid(w.field, w.error, w.focus); return; } }
  const ft = formTopic();
  let answers, emoji = null;
  if (ft === 'crowd') {
    const count = val('count');
    if (!count) { invalid('count', 'val.count'); return; }
    answers = { count: Number(count) };
    if (val('peak')) answers.peak = val('peak');
  } else if (ft === 'obstacle') {
    emoji = val('emoji');
    if (!emoji) { invalid('emoji', 'val.emoji'); return; }
    if (!isAllowedEmoji(emoji)) { invalid('emoji', 'val.emoji.bad'); return; }
  } else {
    const feeling = Number(val('feeling'));
    if (![1, 2, 3].includes(feeling)) { invalid('feeling', 'val.feeling'); return; }
    const picked = noticed();
    if (!picked.length) { invalid('problem', 'val.problems'); return; }
    answers = { feeling, notice: picked };
    if (checkedVals('modes').length) answers.modes = checkedVals('modes');
  }
  const age = val('age');
  if (!age) { invalid('age', 'val.age'); return; }
  // GPS accuracy is only worth storing while the pin is still where the GPS put it
  const accuracy = !later && fix && metres(fix, chosen) < 15 ? Math.round(fix.acc) : null;
  const btn = $('btn-send'); sending = true; btn.disabled = true; $('btn-form-back').disabled = true; btn.textContent = t('form.sending');
  try {
    await ensureSession();
    const when = {
      p_source: later ? 'remembered' : 'here_now',
      p_occurred_date: later ? w.date : null,
      p_time_of_day: later && !w.time ? w.tod : null,
      p_accuracy_m: accuracy,
      p_consent_version: CONSENT_VERSION,
      ...(later && w.time ? { p_occurred_time: w.time } : {})   // only sent when an exact time is used
    };
    const { error } = ft === 'obstacle'
      ? await curDb().rpc('submit_obstacle', { p_lat: chosen.lat, p_lon: chosen.lng, p_age_group: age, p_emoji: emoji, ...when })
      : await curDb().rpc('submit_feedback', { p_lat: chosen.lat, p_lon: chosen.lng, p_age_group: age, p_topic: ft, p_answers: answers, p_improvement: $('improve').value || null, ...when });
    if (error) throw new Error((error.code ? error.code + ' ' : '') + error.message);
    sending = false; setPhase('idle'); toast(t('toast.thanks'));
    if (ft !== topic) setTopic(ft); else loadHotspots();      // show the map of the topic that was just reported
  } catch (err) {
    console.warn('submit_feedback failed:', err.message);
    const key = errorKey(err.message);
    if (key === 'err.session') { authReady = null; supabase && !useLocal && supabase.auth.signOut({ scope: 'local' }).catch(() => {}); }
    setMsg(key);
  } finally {
    sending = false; btn.disabled = false; $('btn-form-back').disabled = false; btn.textContent = t('form.send');
  }
});

/* ---------- boot ---------- */
const chat = initChat({ map, t, getLang: () => lang, $ });
function renderSource() {
  $('local-badge').hidden = !useLocal;
  $('local-badge').title = t('local.badge.title');
}
function refreshData() {
  srcSeq++; hideDetail();
  if (map.getSource('hot')) map.getSource('hot').setData(emptyFC);
  clearObstacles(); areaCount = null; renderCount(); loadHotspots();
}
const settings = initSettings({ $, t, store, getLang: () => lang, getTodayOnly: todayOnly, setTodayOnly, isLocked: () => !configured, getUseLocal: () => useLocal, getLocalDb,
  setUseLocal: (on) => { useLocal = on || !configured; store.set('source', useLocal ? 'local' : 'remote'); authReady = null; renderSource(); loadCategories(); refreshData(); },
  onDataChanged: refreshData });
const search = initSearch({ map, t, getLang: () => lang, bounds: [[BBOX.w, BBOX.s], [BBOX.e, BBOX.n]], inArea: inVauban, maxZoom: MAX_ZOOM,   // search only inside Vauban
  canReport: (lng, lat) => inVauban(lng, lat),
  // "Report here" on a search result: centre the map on it and open the "I remember a place" pin, already on the spot
  onReport: (lng, lat) => {
    if (phase !== 'idle') return;
    map.jumpTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 17) });
    search.reset();
    if (!consentOk) { openDialog($('consent')); return; }
    startPick('later');
  } });
// guided tour: offered once after the consent, and replayable from the "?" button and the info dialog
const tour = initTour({ $, t, store, openDialog, closeDialog, prepare: () => {
  if (phase === 'form' || sending) return false;            // a report is being written: leave it alone
  if (phase !== 'idle') setPhase('idle');
  chat.close(); hideDetail(); closePops();
  return true;
} });
chat.setEnabled(true);                            // the assistant is always on (chat.js shows an offline message when VITE_AGENT_URL is missing)
document.body.dataset.topic = topic;
applyStatic(); renderSource(); renderFormTopic(false); initSliders(); renderLegend(); renderPickHelp(); renderInfoVersion(); setCtrlLabels(); buildTimeSelects();
setPhase('idle');
loadCategories();
if (!consentOk) { $('consent').hidden = false; } else tour.offer();
if (!configured) console.info('No Supabase keys: the app uses the local database.');
