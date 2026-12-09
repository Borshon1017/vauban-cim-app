import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { createClient } from '@supabase/supabase-js';
import './style.css';
import { T, DEFAULT_LANG, CATEGORY_FALLBACK } from './i18n.js';
import { VAUBAN_RING, BBOX, inVauban, nearestEdge, snapInside, onlyInVauban } from './vauban.js';
import { addVaubanLayers, LAYER_KEYS, LAYER_DEFAULTS, BLDG_USES, BLDG_OTHER } from './layers.js';
import { initChat } from './chat.js';
import { initSearch } from './search.js';
import { initTour } from './tour.js';
import { cfg } from './config.js';
import { createLocalDb } from './localdb.js';
import { initSettings } from './settings.js';
import { initTimeMachine, parisToday, validDay, fmtDate, fmtTime } from './timemachine.js';
import { addAllMapImages, addMapImage, iconURL, parseName, ICON_DIAM, ALL_SHIFT, ALL_SCALE, hotScaled } from './report-icons.js';
import { EMOJI_PRESETS, EMOJI_GROUPS, emojiGroupItems, findEmoji, isAllowedEmoji, normEmoji } from './emoji-allow.js';

/* ---------- config ---------- */
const URL = cfg.supabaseUrl;                      // built-in values from .env (config.js)
const KEY = cfg.supabaseKey;
const CONSENT_VERSION = 'v6';                     // bump when the consent / privacy text changes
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
// The old "show only today's reports" setting is gone: the time machine slider replaces it. A value stored by an older build is cleared.
store.set('today', '0');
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
  applyStatic(); tm.render(); renderFormTopic(false); renderLegend(); renderPickHelp(); renderPosNote(); renderDetail(); renderInfoVersion(); setCtrlLabels(); syncLocBubble(); renderTempPin(); setMsg(msgKey); syncDateField(); buildTimeSelects();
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
const formDefault = () => (topic === 'all' ? 'safety' : topic);          // the form has no "All": it starts on Safety
const formTopic = () => (document.querySelector('input[name="topic"]:checked') || {}).value || formDefault();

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
    ['problem', 'feeling', 'modes', 'count', 'emoji'].forEach((n) => document.querySelectorAll(`input[name="${n}"]`).forEach((e) => { e.checked = false; }));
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
if (import.meta.env.DEV) {                                    // ?fakeloc in the address bar: pretend to be in Vauban (dev only)
  import('./dev-fakeloc.js').then(({ installFakeLocation }) => {
    const fake = installFakeLocation();
    if (fake) map.on('click', (e) => { if (e.originalEvent.altKey) fake.moveTo(e.lngLat.lat, e.lngLat.lng); });
  });
}
map.on('styleimagemissing', (e) => { if (parseName(e.id)) addMapImage(map, e.id, ICON_RATIO); });   // safety net: icons are drawn again if the style is ever reloaded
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

/* ---------- "show my location": one round button above the zoom buttons ---------- */
// The position stays on this device: it is only drawn on the map. It is never sent anywhere and never stored.
const LOC = { watch: null, on: false, fix: false, kind: null, centred: false, flying: false, last: null, marker: null };
const ME_DOT_HTML = '<div class="me-pulse"></div><div class="me-core"></div>';   // MapLibre moves the outer element with transform: the animation lives on the inner ones
class LocateControl {
  onAdd() {
    this.el = document.createElement('div'); this.el.className = 'maplibregl-ctrl maplibregl-ctrl-group locate-group';
    this.btn = document.createElement('button'); this.btn.type = 'button'; this.btn.className = 'ctrl-locate';
    this.btn.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-locate"/></svg>';
    this.btn.onclick = () => locClick();
    this.el.appendChild(this.btn);
    LOC.btn = this.btn;
    return this.el;
  }
  onRemove() { this.el.remove(); }
}
map.addControl(new LocateControl(), 'bottom-right');
function locSync() {
  if (!LOC.btn) return;
  LOC.btn.classList.toggle('searching', LOC.on && !LOC.fix);
  LOC.btn.classList.toggle('active', LOC.on && LOC.fix);
  LOC.btn.classList.toggle('free', LOC.on && LOC.fix && !LOC.centred);
  LOC.btn.setAttribute('aria-pressed', String(LOC.on));
}
function fmtDist(m) {
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  const s = (m / 1000).toFixed(1);
  return `${lang === 'fr' ? s.replace('.', ',') : s} km`;
}
function accCircle(lng, lat, r) {
  const ring = [], kLng = 111320 * Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i <= 48; i++) { const a = (i / 48) * 2 * Math.PI; ring.push([lng + (r * Math.cos(a)) / kLng, lat + (r * Math.sin(a)) / 111320]); }
  return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] } };
}
function locDraw(lng, lat, acc) {
  if (!LOC.marker) {
    const el = document.createElement('div'); el.className = 'me-dot';
    el.innerHTML = ME_DOT_HTML + `<button type="button" class="rpt-bubble" tabindex="-1">${esc(t('report.here'))}</button>`;   // the "Report here" bubble shows only for a fix inside Vauban
    el.querySelector('.rpt-bubble').addEventListener('click', (e) => { e.stopPropagation(); reportFromLocation(); });
    LOC.marker = new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).addTo(map);
  } else LOC.marker.setLngLat([lng, lat]);
  if (!map.getSource('me-acc')) {
    if (!map.isStyleLoaded()) {                       // map still loading: draw the circle once it is ready
      map.once('idle', () => { if (LOC.on && LOC.last) locDraw(LOC.last.lng, LOC.last.lat, acc); });
      return;
    }
    map.addSource('me-acc', { type: 'geojson', data: emptyFC });
    const before = map.getLayer('hot-icon') ? 'hot-icon' : undefined;
    map.addLayer({ id: 'me-acc-fill', type: 'fill', source: 'me-acc', paint: { 'fill-color': '#1a73e8', 'fill-opacity': 0.12 } }, before);
    map.addLayer({ id: 'me-acc-line', type: 'line', source: 'me-acc', paint: { 'line-color': '#1a73e8', 'line-opacity': 0.3, 'line-width': 1 } }, before);
  }
  map.getSource('me-acc').setData(accCircle(lng, lat, Math.max(acc || 0, 5)));
}
function locStop() {
  if (LOC.watch != null) { try { navigator.geolocation.clearWatch(LOC.watch); } catch { /* ignore */ } }
  LOC.watch = null; LOC.on = false; LOC.fix = false; LOC.kind = null; LOC.centred = false; LOC.last = null;
  if (LOC.marker) { LOC.marker.remove(); LOC.marker = null; }
  const src = map.getSource('me-acc'); if (src) src.setData(emptyFC);
  locSync();
}
// the small "Report here" bubble above the blue dot: only for a position inside Vauban, and only when nothing else is going on
function syncLocBubble() {
  if (!LOC.marker) return;
  const el = LOC.marker.getElement(), show = LOC.on && LOC.fix && LOC.kind === 'in' && phase === 'idle';
  el.classList.toggle('can-report', show);
  const b = el.querySelector('.rpt-bubble'); if (b) { b.tabIndex = show ? 0 : -1; b.textContent = t('report.here'); }
}
function locFrame() {                                // bring the person (or, outside Vauban, the person and the district) into view
  const { lng, lat } = LOC.last;
  LOC.centred = true; LOC.flying = true; map.once('moveend', () => { LOC.flying = false; });
  if (LOC.kind === 'in') map.flyTo({ center: [lng, lat], zoom: Math.min(17, MAX_ZOOM), duration: 800 });
  else map.fitBounds([[Math.min(lng, BBOX.w), Math.min(lat, BBOX.s)], [Math.max(lng, BBOX.e), Math.max(lat, BBOX.n)]],
    { padding: { top: 190, bottom: 200, left: 60, right: 70 }, maxZoom: 16, duration: 800 });   // bottom: clear of the message and the report button
  locSync();
}
function locUpdate(pos) {
  if (!LOC.on) return;
  const { longitude: lng, latitude: lat, accuracy: acc } = pos.coords;
  const inMap = lng >= MAX_BOUNDS[0][0] && lng <= MAX_BOUNDS[1][0] && lat >= MAX_BOUNDS[0][1] && lat <= MAX_BOUNDS[1][1];
  const edge = inVauban(lng, lat) ? { d: 0 } : nearestEdge(lng, lat);
  if (!inMap) { locStop(); toast(t('locate.far', { d: fmtDist(edge.d) })); return; }   // far away: only say so, the map stays on Vauban
  const kind = edge.d <= Math.min(acc || 0, 100) ? 'in' : 'out';
  LOC.fix = true; LOC.last = { lng, lat, acc: acc || 0 };
  locDraw(lng, lat, acc);
  if (kind !== LOC.kind) {
    LOC.kind = kind; locFrame();
    if (kind === 'out') toast(t('locate.out', { d: fmtDist(edge.d) }));
  } else if (kind === 'in' && LOC.centred && !LOC.flying && phase === 'idle') map.easeTo({ center: [lng, lat], duration: 600 });   // follow
  locSync(); syncLocBubble();
}
function locError(err) {
  if (!LOC.on) return;
  if (err && err.code === 1) { locStop(); toast(t('locate.denied')); }
  else if (!LOC.fix) { locStop(); toast(t('locate.fail')); }       // once we have a position, a late timeout is ignored
}
function locClick() {
  if (LOC.on && LOC.fix && !LOC.centred) { locFrame(); return; }   // panned away: bring me back and follow again
  if (LOC.on) { locStop(); return; }                               // searching or centred: turn off
  if (!navigator.geolocation || !window.isSecureContext) { toast(t('locate.https')); return; }
  LOC.on = true; locSync();
  try {
    LOC.watch = navigator.geolocation.watchPosition(locUpdate, locError, { enableHighAccuracy: true, timeout: 12000, maximumAge: 2000 });
  } catch { locStop(); toast(t('locate.fail')); }
}
map.on('dragstart', () => { if (LOC.on && LOC.centred) { LOC.centred = false; locSync(); } });   // the person moved the map: stop following
function setCtrlLabels() {
  const set = (sel, key) => { const el = document.querySelector(sel); if (el) { el.setAttribute('aria-label', t(key)); el.title = t(key); } };
  set('.maplibregl-ctrl-zoom-in', 'zoom.in'); set('.maplibregl-ctrl-zoom-out', 'zoom.out');
  set('.ctrl-compass', 'compass'); set('.ctrl-locate', 'locate'); set('.ctrl-rot-left', 'rotate.left'); set('.ctrl-rot-right', 'rotate.right'); set('.credits-btn', 'attrib.toggle');
  map.getCanvas().setAttribute('aria-label', t('map.label'));
}

let swallowTap = 0;                                 // time of a tap that closed the legend or layers popover: it must not drop a report pin
const emptyFC = { type: 'FeatureCollection', features: [] };
/* report icons (face = safety, people = crowd): symbol layers per source, with a number badge on the lower edge.
   In the "All" topic the icons are smaller and Safety sits left of Crowd. */
const HOT_ON = ['boolean', ['feature-state', 'on'], false];
const HOT_CLASS = ['step', ['to-number', ['get', 'avg_score'], 2], 'bad', 1.67, 'warn', 2.34, 'good'];   // same limits as the detail card
const HOT_LAYERS = ['hot-icon', 'hot2-icon'];
const ICON_RATIO = Math.min(3, Math.max(2, Math.ceil(window.devicePixelRatio || 1)));
const BADGE_ZOOM = 15, GROW = 1.18;                    // number badges show from this zoom; the hovered or selected icon is 18% bigger
const iconSize = (k, grow) => hotScaled(k, (d) => (d * grow) / ICON_DIAM);
const badgeShift = (k, grow, isz, em) => hotScaled(k, (d) => [0, (d * grow * 0.56) / (isz * em)], true);   // the badge sits on the lower edge of the circle
const badgeText = (all, on) => (all ? 9 : 10) * (on ? 1.1 : 1);
const BADGE_K = 0.7;                                   // the count badge is small, so the face or people stay visible above it
function styleHot() {
  if (!map.getLayer('hot-icon') || !map.getLayer('hot2-icon')) return;
  const all = topic === 'all', k = all ? ALL_SCALE : 1;
  for (const [pre, dx] of [['hot', -ALL_SHIFT], ['hot2', ALL_SHIFT]]) {
    const tr = all ? [dx, 0] : [0, 0];
    for (const on of [false, true]) {
      const g = on ? GROW : 1, sfx = on ? '-on' : '', ts = badgeText(all, on), isz = BADGE_K * (all ? 0.9 : 1) * (on ? 1.1 : 1);
      map.setLayoutProperty(`${pre}-icon${sfx}`, 'icon-size', iconSize(k, g));
      map.setPaintProperty(`${pre}-icon${sfx}`, 'icon-translate', tr);
      map.setLayoutProperty(`${pre}-badge${sfx}`, 'icon-size', isz);
      map.setLayoutProperty(`${pre}-badge${sfx}`, 'icon-offset', badgeShift(k, g, isz, 1));
      map.setLayoutProperty(`${pre}-badge${sfx}`, 'text-size', ts);
      map.setLayoutProperty(`${pre}-badge${sfx}`, 'text-offset', badgeShift(k, g, 1, ts));
      map.setPaintProperty(`${pre}-badge${sfx}`, 'icon-translate', tr);
      map.setPaintProperty(`${pre}-badge${sfx}`, 'text-translate', tr);
    }
  }
}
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

  // two sources: 'hot' (Safety, or the one topic shown) and 'hot2' (Crowd, only in the "All" topic, drawn beside the Safety circles)
  for (const src of ['hot', 'hot2']) map.addSource(src, { type: 'geojson', data: emptyFC, generateId: true });
  addAllMapImages(map, ICON_RATIO);
  for (const pre of ['hot', 'hot2']) {
    for (const on of [false, true]) {
      const sfx = on ? '-on' : '', op = on ? ['case', HOT_ON, 1, 0] : ['case', HOT_ON, 0, 1];
      // layout properties cannot follow feature-state, so the bigger icon is a second layer that fades in while the icon is hovered or selected
      map.addLayer({ id: `${pre}-icon${sfx}`, type: 'symbol', source: pre,
        layout: { 'icon-image': ['concat', 'rp-', ['get', 't'], '-', HOT_CLASS], 'icon-size': 1, 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['get', 'reports'] },
        paint: { 'icon-opacity': op, 'icon-opacity-transition': { duration: 150 } } });
    }
    for (const on of [false, true]) {
      const sfx = on ? '-on' : '', op = on ? ['case', HOT_ON, 1, 0] : ['case', HOT_ON, 0, 1];
      map.addLayer({ id: `${pre}-badge${sfx}`, type: 'symbol', source: pre, minzoom: BADGE_ZOOM,
        layout: { 'icon-image': ['concat', 'rpb-', HOT_CLASS], 'icon-size': 1, 'icon-allow-overlap': true, 'icon-ignore-placement': true,
          'text-field': ['to-string', ['get', 'reports']], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-allow-overlap': true, 'text-ignore-placement': true, 'symbol-sort-key': ['get', 'reports'] },
        paint: { 'text-color': '#ffffff', 'icon-opacity': op, 'text-opacity': op, 'icon-opacity-transition': { duration: 150 }, 'text-opacity-transition': { duration: 150 } } });
    }
  }
  styleHot();

  // tap on the map (nothing else is open): a circle opens its card, an empty place inside Vauban gets a "Report here" pin
  map.on('click', (e) => {
    if (phase !== 'idle') return;
    if (e.originalEvent && e.originalEvent.target && e.originalEvent.target.closest && e.originalEvent.target.closest('.rpt-pin, .me-dot, .obs-marker')) return;
    if (document.body.classList.contains('tour-open') || document.querySelector('.modal:not([hidden])')) return;
    const r = 16, box = [[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]];
    const layers = HOT_LAYERS.filter((l) => map.getLayer(l));
    const hit = layers.length ? map.queryRenderedFeatures(box, { layers }) : [];
    if (hit.length) {                                  // several icons under the finger (All topic): take the one whose centre is nearest
      const sh = topic === 'all' ? ALL_SHIFT : 0, d2 = (f) => { const p = map.project(f.geometry.coordinates); return (p.x + (f.source === 'hot2' ? sh : -sh) - e.point.x) ** 2 + (p.y - e.point.y) ** 2; };
      const best = hit.reduce((a, f) => (d2(f) < d2(a) ? f : a));
      swallowTap = 0; removeTempPin(); showDetail(best.properties); markHot('sel', { src: best.source, id: best.id }); return;
    }
    if (performance.now() - swallowTap < 1500) { swallowTap = 0; return; }   // this tap only closed a popover
    hideDetail();
    tapReport(e.lngLat);
  });
  map.on('movestart', () => { swallowTap = 0; });
  for (const l of HOT_LAYERS) {
    map.on('mouseenter', l, () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mousemove', l, (e) => { if (e.features && e.features.length) markHot('hov', { src: e.features[0].source, id: e.features[0].id }); });
    map.on('mouseleave', l, () => { map.getCanvas().style.cursor = ''; markHot('hov', null); });
  }
  loadHotspots();
  // the team's QGIS data: flat in 2D, 3D with the design rules when the experimental view is on
  addVaubanLayers(map).then((ctl) => { layerCtl = ctl; applyLayers(); }).catch((e) => console.warn('Vauban layers', e));
});

let areaCount = null;
function renderCount() {
  const obs = topic === 'obstacle';
  if (topic === 'all') { $('count').textContent = areaCount === null ? '' : t('count.all', { a: areaCount.a, o: areaCount.o }); return; }
  $('count').textContent = areaCount === null ? '' : areaCount === 0 ? t('count.none')
    : t(areaCount === 1 ? (obs ? 'count.obs.one' : 'count.areas.one') : (obs ? 'count.obs.many' : 'count.areas.many'), { n: areaCount });
}
// the little faces / people in the legend pill and popover: same drawing as on the map
function renderLegendIcons() {
  const cur = topic === 'crowd' ? 'crowd' : 'safety';
  document.querySelectorAll('img[data-ic]').forEach((im) => { const [k, c] = im.dataset.ic.split('-'); const src = iconURL(k === 'cur' ? cur : k, c); if (im.getAttribute('src') !== src) im.src = src; });
}
function renderLegend() {
  const obs = topic === 'obstacle', all = topic === 'all';
  document.querySelector('.lg-dots').hidden = obs || all; $('lg-hint').hidden = !obs; $('lg-all').hidden = !all;
  if (all) { /* the pill shows both scales as dots; the words are in the legend popover */ }
  else if (obs) { $('lg-hint').textContent = map.getZoom() >= OBS_ZOOM ? '' : t('legend.zoom'); $('lg-hint').hidden = map.getZoom() >= OBS_ZOOM; }
  else {
    const keys = topic === 'crowd' ? ['legend.crowded', 'legend.busy', 'legend.calm'] : ['legend.unsafe', 'legend.hard', 'legend.good'];
    $('lg-bad').textContent = t(keys[0]); $('lg-warn').textContent = t(keys[1]); $('lg-good').textContent = t(keys[2]);
  }
  renderLegendIcons(); renderCount(); renderLegendPop();
}
/* ---- obstacles: emoji markers, shown from zoom 16 ---- */
let obsMarkers = [];
function clearObstacles() { obsMarkers.forEach((m) => m.remove()); obsMarkers = []; }
function updateObsZoom() {
  document.body.classList.toggle('obs-zoom', (topic === 'obstacle' || topic === 'all') && map.getZoom() >= OBS_ZOOM);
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
// The map is asked with get_hotspots_at / get_obstacles_at (time machine window, group keys, last report date). A database that has not
// run supabase/15_time_machine_votes.sql does not have them: ask the old functions, show everything, hide the slider and the vote buttons,
// and say so once in the console. The older get_hotspots / get_obstacles may also lack p_today (09_today_param.sql): same idea.
let noTimeFns = false, noTodayParam = false;
const missingFn = (e) => e && (e.code === 'PGRST202' || e.code === '42883' || /could not find the function/i.test(e.message || ''));
function timeFallback() {
  if (!noTimeFns) { noTimeFns = true; console.warn('The database has no time machine functions yet (run supabase/15_time_machine_votes.sql). Time machine and "Still there?" are hidden.'); }   // two loads can fail together: warn once
  tm.disable();
}
async function rpcOld(name, args) {
  if (noTodayParam) return curDb().rpc(name, args);
  const r = await curDb().rpc(name, { ...args, p_today: false });
  if (!missingFn(r.error)) return r;
  noTodayParam = true; console.warn('The database has no p_today parameter yet (run supabase/09_today_param.sql).');
  return curDb().rpc(name, args);
}
async function rpcMap(name, args = {}) {
  await timeReady;
  const w = noTimeFns ? null : tm.window();
  if (w) {
    const r = await curDb().rpc(name === 'get_hotspots' ? 'get_hotspots_at' : 'get_obstacles_at', { ...args, ...w });
    if (!missingFn(r.error)) return r;
    timeFallback();
  }
  return rpcOld(name, args);
}
// the slider: from the earliest report to today. Changing it reloads the map for that window (debounced inside timemachine.js).
const tm = initTimeMachine({ $, t: (k, v) => t(k, v), getLang: () => lang, onChange: () => { srcSeq++; hideDetail(); loadHotspots(); }, onToggle: (on) => { if (on) { hideDetail(); closeLayers(false); closeLegend(false); placeTm(); } } });
function placeTm() {
  if (tm.box.hidden) return;
  const r = tm.btn.getBoundingClientRect(), vw = window.innerWidth, w = Math.min(430, vw - 24);
  tm.box.style.width = w + 'px';
  tm.box.style.left = Math.max(12, Math.min(r.right - w, vw - w - 12)) + 'px';      // under the button, kept 12 px inside the screen
  tm.box.style.top = (r.bottom + 8) + 'px';
}
window.addEventListener('resize', placeTm);
let timeReady = Promise.resolve();
async function loadTimeRange() {
  if (noTimeFns) return;
  const seq = srcSeq;
  try {
    const { data, error } = await curDb().rpc('get_time_range');
    if (seq !== srcSeq) return;
    if (error) { if (missingFn(error)) timeFallback(); else console.warn('get_time_range failed:', error.message); return; }
    if (!validDay(data)) { console.warn('get_time_range returned', data); return; }
    tm.setRange(String(data).slice(0, 10), parisToday());
  } catch (e) { console.warn('get_time_range failed:', e && e.message); }
}
const syncTimeRange = () => { timeReady = loadTimeRange(); return timeReady; };
// Blocked areas (set by the admin, invisible to visitors): kept in memory only, never drawn. The server refuses reports there too (trigger),
// this just saves the visitor a form. A database that has not run supabase/14_admin.sql has no get_blocked_areas: no areas, warn once.
let blockedRings = [];
let noBlockedFn = false;
function ringHas(ring, lng, lat) {                  // ray casting, same as inVauban
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inBlocked = (lng, lat) => blockedRings.some((r) => ringHas(r, lng, lat));   // holes do not matter
async function loadBlocked() {
  const seq = srcSeq;
  let rings = [];
  try {
    const { data, error } = await curDb().rpc('get_blocked_areas');
    if (error) {
      if (missingFn(error)) { if (!noBlockedFn) { noBlockedFn = true; console.warn('The database has no get_blocked_areas yet (run supabase/14_admin.sql). No blocked areas.'); } }
      else console.warn('get_blocked_areas failed:', error.message);
    } else {
      for (const a of Array.isArray(data) ? data : []) {
        const g = a && a.polygon;
        if (!g) continue;
        if (g.type === 'Polygon' && g.coordinates[0]) rings.push(g.coordinates[0]);
        else if (g.type === 'MultiPolygon') for (const p of g.coordinates) if (p[0]) rings.push(p[0]);
      }
    }
  } catch (e) { console.warn('get_blocked_areas failed:', e && e.message); rings = []; }
  if (seq === srcSeq) blockedRings = rings;
}
const spotsFC = async () => { const { data, error } = await rpcMap('get_obstacles'); return { fc: error ? null : onlyInVauban(data), error }; };
async function hotFC(asked) {
  let { data, error } = await rpcMap('get_hotspots', { p_topic: asked });
  if (error && asked === 'safety') ({ data, error } = await rpcMap('get_hotspots'));   // database without topics yet
  return { fc: error ? null : onlyInVauban(data), error };
}
const tagged = (fc, tp) => ({ ...fc, features: fc.features.map((f) => ({ ...f, properties: { ...f.properties, t: tp } })) });   // 't' = the topic of a circle (used by the detail card)
function setHot(src, fc) { if (map.getSource(src)) map.getSource(src).setData(fc); }
async function loadObstacles() {
  const seq = srcSeq;
  const { fc, error } = await spotsFC();
  if (topic !== 'obstacle' || seq !== srcSeq) return;
  if (error) { console.warn('obstacles', error.message); areaCount = null; renderCount(); return; }
  drawObstacles(fc); areaCount = fc.features.length; renderCount();
}
async function loadAll() {
  const seq = srcSeq;
  const [s, c, o] = await Promise.all([hotFC('safety'), hotFC('crowd'), spotsFC()]);
  if (topic !== 'all' || seq !== srcSeq) return;
  hotMark.hov = hotMark.sel = null; markHot.prev = [];
  if (s.fc) setHot('hot', tagged(s.fc, 'safety')); else console.warn('hotspots', s.error.message);
  if (c.fc) setHot('hot2', tagged(c.fc, 'crowd')); else console.warn('hotspots', c.error.message);
  if (o.fc) drawObstacles(o.fc); else console.warn('obstacles', o.error.message);
  areaCount = (s.fc || c.fc || o.fc) ? { a: (s.fc ? s.fc.features.length : 0) + (c.fc ? c.fc.features.length : 0), o: o.fc ? o.fc.features.length : 0 } : null;
  renderCount();
}
async function loadHotspots() {
  if (!map.getSource('hot')) return;
  if (topic === 'obstacle') return loadObstacles();
  if (topic === 'all') return loadAll();
  const asked = topic, seq = srcSeq;
  const { fc, error } = await hotFC(asked);
  if (asked !== topic || seq !== srcSeq) return;                                                               // the person switched topic meanwhile
  if (error) { console.warn('hotspots', error.message); areaCount = null; renderCount(); return; }
  hotMark.hov = hotMark.sel = null; markHot.prev = [];      // new data = new ids
  setHot('hot', tagged(fc, asked));
  areaCount = fc.features.length; renderCount();
}
function setTopic(next) {
  if (next === topic) return;
  topic = next; hideDetail(); document.body.dataset.topic = topic;
  document.querySelectorAll('[data-topic]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.topic === topic)));
  setHot('hot', emptyFC); setHot('hot2', emptyFC); styleHot(); chat.restyle(); removeTempPin();
  clearObstacles(); updateObsZoom();
  areaCount = null; renderLegend(); loadHotspots();
}
document.querySelectorAll('[data-topic]').forEach((b) => { b.onclick = () => setTopic(b.dataset.topic); });
const reloadMap = () => { syncTimeRange(); loadHotspots(); };
setInterval(() => { if (!document.hidden) reloadMap(); }, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) reloadMap(); });

let detailProps = null;
function renderDetail() {
  const d = $('detail');
  if (!detailProps) { d.hidden = true; return; }
  const p = detailProps, avg = Number(p.avg_score), n = Number(p.reports);
  if (p.emoji) {                                                            // an obstacle
    d.setAttribute('aria-label', t('detail.label'));
    d.innerHTML = `<div><button class="det-x" type="button" id="det-close" aria-label="${t('detail.close')}"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button><b><span class="big" aria-hidden="true">${esc(p.emoji)}</span>${esc(obstacleLabel(p.emoji))}</b>` +
      `<span>${countWhen(p, n)}</span>${voteHtml(p, 'spot')}` +
      `</div>`;
    d.hidden = false; $('det-close').onclick = hideDetail; bindVote(); return;
  }
  const tp = p.t || topic, f = (avg < 1.67 ? 0 : avg < 2.34 ? 1 : 2), word = FEEL[tp][f];
  let lines;
  if (tp === 'crowd') {
    lines = `<span>${t('detail.crowd', { f: t('detail.feel.' + word) })}</span>`;
  } else {
    const topicLine = ['good_place', 'crowd_calm'].includes(p.top_category) ? t('detail.topic.none') : t('detail.topic', { c: esc(catName(p.top_category)) });
    lines = `<span>${topicLine}</span><span>${t('detail.feel', { f: t('detail.feel.' + word) })}</span>`;
  }
  d.setAttribute('aria-label', t('detail.label'));
  d.innerHTML = `<div><button class="det-x" type="button" id="det-close" aria-label="${t('detail.close')}"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button><b>${countWhen(p, n, true)}</b>${lines}` +
    `${commentsHtml(p)}${voteHtml(p, 'cell')}</div>`;
  d.hidden = false;
  $('det-close').onclick = hideDetail;
  bindVote();
}
// "3 reports here · latest on 09/12/2026 at 13:47": the date and time (Paris) of the latest report in this square or spot, never the age.
// Only the new database functions send last_at; the old build shows the count alone.
function countWhen(p, n, inHeading) {
  const cnt = t(n === 1 ? 'detail.reports.one' : 'detail.reports.many', { n });
  if (!p.last_at || isNaN(Date.parse(p.last_at))) return cnt;
  const when = t(n === 1 ? 'detail.when.one' : 'detail.when.last', { d: fmtDate(p.last_at), h: fmtTime(p.last_at, lang) });
  return inHeading ? `<span class="hd">${cnt}<span class="when"> · ${when}</span></span>` : `${cnt} · ${when}`;
}
/* "Still there?": one answer for the square or spot shown. A "No" hides the older reports of that group from the public map (server rule). */
const votes = new Map();                          // group_key -> { state: 'yes' | 'no' | 'busy', err: i18n key }, kept while the page is open
function voteHtml(p, kind) {
  if (!p.group_key || noTimeFns || !tm.available || !tm.atToday()) return '';      // old database, or a past window: nothing to answer
  const v = votes.get(p.group_key) || {};
  if (v.state === 'yes') return `<div class="vote"><span class="vthanks" role="status">${t('vote.thanks')}</span></div>`;
  const off = v.state === 'busy' ? ' disabled' : '';
  return `<div class="vote" role="group" aria-label="${esc(t('vote.q.' + kind))}"><span class="vq">${t('vote.q.' + kind)}</span>` +
    `<button class="btn soft" type="button" data-vote="yes"${off}>${t('vote.yes')}</button><button class="btn soft" type="button" data-vote="no"${off}>${t('vote.no')}</button></div>` +
    (v.err ? `<span class="verr" role="alert">${t(v.err)}</span>` : '');
}
function bindVote() { document.querySelectorAll('#detail [data-vote]').forEach((b) => { b.onclick = () => castVote(b.dataset.vote === 'yes'); }); }
async function castVote(still) {
  const p = detailProps, key = p && p.group_key;
  if (!key || (votes.get(key) || {}).state === 'busy') return;
  if (!consentOk) { openDialog($('consent')); return; }         // same as reporting: accept the consent first
  votes.set(key, { state: 'busy' }); renderDetail();
  try {
    await ensureSession();
    const { error } = await curDb().rpc('vote_report', { p_group_key: key, p_still: still });
    if (error) throw new Error((error.code ? error.code + ' ' : '') + error.message);
    if (still) { votes.set(key, { state: 'yes' }); if (detailProps === p) renderDetail(); return; }
    votes.delete(key); toast(t('vote.thanks')); hideDetail(); loadHotspots();      // the group disappears from the current view
  } catch (err) {
    console.warn('vote_report failed:', err.message);
    const k = errorKey(err.message);
    if (k === 'err.session') { authReady = null; supabase && !useLocal && supabase.auth.signOut({ scope: 'local' }).catch(() => {}); }
    votes.set(key, { err: k });
    if (detailProps === p) renderDetail();
  }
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
const hotMark = { hov: null, sel: null };                 // each is null or { src, id }
const hotKey = (r) => (r ? r.src + ':' + r.id : null);
function markHot(kind, ref) {
  if (hotKey(hotMark[kind]) === hotKey(ref)) return;
  hotMark[kind] = ref;
  const on = [hotMark.hov, hotMark.sel].filter((r) => r && r.id != null), keys = new Set(on.map(hotKey));
  (markHot.prev || []).forEach((r) => { if (!keys.has(hotKey(r)) && map.getSource(r.src)) map.setFeatureState({ source: r.src, id: r.id }, { on: false }); });
  on.forEach((r) => { if (map.getSource(r.src)) map.setFeatureState({ source: r.src, id: r.id }, { on: true }); });
  markHot.prev = on;
}
function showDetail(p) { removeTempPin(); if (p.group_key && (votes.get(p.group_key) || {}).err) votes.delete(p.group_key); detailProps = p; renderDetail(); }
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
function openLayers() { hideDetail(); closeLegend(false); tm.close(); layersPop.hidden = false; layersBtn.setAttribute('aria-expanded', 'true'); placeLayers(); $('layers-close').focus({ preventScroll: true }); }
function closeLayers(refocus) { if (layersPop.hidden) return; layersPop.hidden = true; layersBtn.setAttribute('aria-expanded', 'false'); if (refocus) layersBtn.focus({ preventScroll: true }); }
layersBtn.onclick = () => (layersPop.hidden ? openLayers() : closeLayers(true));
$('layers-close').onclick = () => closeLayers(true);
document.addEventListener('pointerdown', (e) => { if (!layersPop.hidden && !layersPop.contains(e.target) && !layersBtn.contains(e.target)) { closeLayers(false); swallowTap = performance.now(); } }, true);
window.addEventListener('resize', () => { if (!layersPop.hidden) placeLayers(); });
/* map legend: the legend pill opens a compact popover under it (same family as the layers one; only one open at a time) */
const legendPop = $('legend-pop'), legendBtn = $('legend');
const USE_KEYS = ['use.home', 'use.shop', 'use.industry', 'use.religious', 'use.sport', 'use.annex'];   // same order as BLDG_USES
$('lgp-uses').innerHTML = [...BLDG_USES.map(([, c], i) => [c, USE_KEYS[i]]), [BLDG_OTHER, 'use.other']]
  .map(([c, k]) => `<span class="lgp-item"><span class="lgx-sw use" style="background:${c}" aria-hidden="true"></span><span data-i18n="${k}"></span></span>`).join('');
function renderLegendPop() {
  const obs = topic === 'obstacle', all = topic === 'all';
  $('lgp-dots').hidden = obs || all; $('lgp-all').hidden = !all; $('lgp-note').hidden = obs; $('lgp-obs').hidden = !obs;
  if (all) {
    [['s', ['legend.unsafe', 'legend.hard', 'legend.good']], ['c', ['legend.crowded', 'legend.busy', 'legend.calm']]].forEach(([k, keys]) => {
      ['bad', 'warn', 'good'].forEach((w, i) => { $(`lgp-${k}-${w}`).textContent = t(keys[i]); });
    });
  } else if (!obs) { $('lgp-bad').textContent = $('lg-bad').textContent; $('lgp-warn').textContent = $('lg-warn').textContent; $('lgp-good').textContent = $('lg-good').textContent; }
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
function openLegend() { hideDetail(); closeLayers(false); tm.close(); legendPop.hidden = false; legendBtn.setAttribute('aria-expanded', 'true'); renderLegendPop(); placeLegend(); $('legend-close').focus({ preventScroll: true }); }
function closeLegend(refocus) { if (legendPop.hidden) return; legendPop.hidden = true; legendBtn.setAttribute('aria-expanded', 'false'); if (refocus) legendBtn.focus({ preventScroll: true }); }
function closePops() { closeLayers(false); closeLegend(false); }
legendBtn.onclick = () => (legendPop.hidden ? openLegend() : closeLegend(true));
$('legend-close').onclick = () => closeLegend(true);
document.addEventListener('pointerdown', (e) => { if (!legendPop.hidden && !legendPop.contains(e.target) && !legendBtn.contains(e.target)) { closeLegend(false); swallowTap = performance.now(); } }, true);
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
// first screen: welcome (name + 3 sentences), then the consent and age check
function consentStep(step) {
  $('consent').dataset.step = step;
  $('consent').querySelector('.card').scrollTop = 0;
  const el = step === 'terms' ? $('c-title') : $('c-help');
  el.tabIndex = el.tabIndex < 0 ? -1 : el.tabIndex; el.focus({ preventScroll: true });
}
$('c-help').onclick = () => consentStep('terms');
$('c-back').onclick = () => consentStep('welcome');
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
  else if (phase === 'idle' && tempPin) removeTempPin();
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
let direct = false;          // the form was opened straight from a tap on the map or from the location bubble (no pin-placing step): closing it goes back to the map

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
  $('sheet').hidden = p !== 'form';
  if (p !== 'idle') removeTempPin();
  if (p !== 'pick') clearPickDot();
  $('btn-settings').disabled = p !== 'idle';
  $('btn-chat').disabled = p !== 'idle';
  if (p !== 'idle') { hideDetail(); $('toast').hidden = true; chat.close(); closePops(); }
  if (p === 'idle') {
    reportMode = null; fix = null; fixState = null; locating = false; locateSeq++; chosen = null; direct = false;
    $('form').reset(); $('more').open = false; setMsg(null); noticeOrder = []; pickedExtra = null; moreOpen = false; pickQuery = ''; renderEmojis();
  }
  syncCrosshair(); syncPickButtons(); syncLocBubble();
  const focusEl = { idle: $('btn-report'), mode: $('mode-title'), pick: $('pick-help') }[p];
  if (focusEl && p !== 'idle') { focusEl.tabIndex = -1; focusEl.focus({ preventScroll: true }); }
}
function setPickHelp(key, vars = null) { pickHelp = { key, vars }; renderPickHelp(); }
function renderPickHelp() { $('pick-help').textContent = t(pickHelp.key, pickHelp.vars); }
let outsidePin = false, savedHelp = null;
function syncNext() { $('btn-pick-ok').disabled = locating || outsidePin; }
// while the pin is placed: if it is outside Vauban, say so at once, gray the pin and block "Next" (the database refuses it too)
// the pin of "I am here now" only exists once a real position inside Vauban has arrived (else it would look like "you are here")
function syncCrosshair() {
  const show = phase === 'pick' && !(reportMode === 'now' && fixState !== 'ok');
  $('crosshair').hidden = !show;
  if (!show) { outsidePin = false; $('crosshair').classList.remove('outside'); }
}
// now-mode without a usable position: no "Next", but a way to choose the place on the map instead
function syncPickButtons() {
  const now = phase === 'pick' && reportMode === 'now';
  $('btn-pick-ok').hidden = now && fixState !== 'ok';
  $('btn-pick-map').hidden = !(now && !locating && (fixState === 'outside' || fixState === 'fail'));
}
let pickDot = null;
function clearPickDot() { if (pickDot) { pickDot.remove(); pickDot = null; } }
function showPickDot(lng, lat) {                       // the real position (blue dot), only while placing the pin and only for a real fix
  if (LOC.marker) return;                              // "my location" already draws it
  clearPickDot();
  const el = document.createElement('div'); el.className = 'me-dot'; el.setAttribute('aria-hidden', 'true'); el.innerHTML = ME_DOT_HTML;
  pickDot = new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).addTo(map);
}
function checkPin() {
  if (phase !== 'pick' || $('crosshair').hidden) return;
  const c = map.getCenter(), out = !inVauban(c.lng, c.lat);
  if (out === outsidePin) return;
  outsidePin = out; $('crosshair').classList.toggle('outside', out);
  if (out) { if (!/outside/.test(pickHelp.key)) { savedHelp = { ...pickHelp }; setPickHelp('pick.outside'); } }
  else if (savedHelp) { setPickHelp(savedHelp.key, savedHelp.vars); savedHelp = null; }
  syncNext();
}
map.on('move', checkPin);

$('btn-report').onclick = () => {
  if (!consentOk) { openDialog($('consent')); return; }
  setPhase('mode');
};
$('mode-cancel').onclick = () => setPhase('idle');
$('mode-now').onclick = () => { if (!locked()) startPick('now'); };
$('mode-later').onclick = () => { if (!locked()) startPick('later'); };
$('btn-pick-cancel').onclick = () => setPhase('idle');
$('btn-gps').onclick = () => locate();
$('btn-pick-map').onclick = () => { if (phase === 'pick' && reportMode === 'now') startPick('later'); };

function startPick(mode) {
  reportMode = mode; setPhase('pick');
  if (view3d) set3d(false);
  if (mode === 'later') { const c = map.getCenter(); if (!inVauban(c.lng, c.lat)) map.easeTo({ center: CAMPUS, zoom: Math.max(map.getZoom(), 16), duration: 600 }); }   // looking elsewhere: bring the map back to Vauban
  $('btn-gps').hidden = mode !== 'now';
  if (mode === 'now') locate(); else { locateSeq++; locating = false; syncNext(); setPickHelp('pick.later'); }
  syncCrosshair(); syncPickButtons();
}

function locate() {
  const my = ++locateSeq;
  if (!navigator.geolocation) { fixState = 'fail'; setPickHelp('pick.now.unsupported'); syncCrosshair(); syncPickButtons(); return; }
  locating = true; fix = null; fixState = null; clearPickDot(); setPickHelp('pick.now.finding'); syncNext(); syncCrosshair(); syncPickButtons();
  const stale = () => my !== locateSeq || phase !== 'pick' || reportMode !== 'now';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      if (stale()) return;
      locating = false; syncNext();
      const { longitude: gLng, latitude: gLat, accuracy: acc } = pos.coords;
      // allow for GPS error near the boundary: a fix just outside the line is put on the closest point inside
      const p = snapInside(gLng, gLat, acc);
      if (!p) { fixState = 'outside'; setPickHelp('pick.now.outside'); syncCrosshair(); syncPickButtons(); return; }
      const { lng, lat } = p;
      fix = { lng, lat, acc: p.snapped ? Math.max(acc, 30) : acc }; fixState = 'ok';
      syncCrosshair(); syncPickButtons(); checkPin(); showPickDot(gLng, gLat);
      map.flyTo({ center: [lng, lat], zoom: Math.min(17.5, MAX_ZOOM), duration: 600 });
      if (p.snapped) setPickHelp('pick.now.edge');
      else setPickHelp(acc > LOW_ACC_M ? 'pick.now.lowacc' : 'pick.now.found', { m: Math.round(acc) });
    },
    (err) => {
      if (stale()) return;
      locating = false; syncNext(); fixState = 'fail';
      setPickHelp(err && err.code === 1 ? 'pick.now.denied' : 'pick.now.fail');   // code 1 = the browser/OS blocks location for this site
      syncCrosshair(); syncPickButtons();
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
  if (inBlocked(c.lng, c.lat) || (reportMode === 'now' && fix && inBlocked(fix.lng, fix.lat))) { toast(t('blocked.here')); return; }
  if (reportMode === 'now') {
    if (!fix) { setPickHelp(fixState === 'outside' ? 'pick.now.outside' : 'pick.now.fail'); return; }
    const d = metres(fix, { lat: c.lat, lng: c.lng });
    if (d > Math.max(FAR_FROM_FIX_M, fix.acc)) {             // not really "here": ask when it happened instead
      reportMode = 'later'; $('btn-gps').hidden = true; setPickHelp('pick.now.far'); syncPickButtons(); return;
    }
    if (fix.acc > LOW_ACC_M && d < 15) { setPickHelp('pick.now.lowacc', { m: Math.round(fix.acc) }); return; }
  }
  chosen = { lat: c.lat, lng: c.lng };
  openForm();
};

/* ---------- tap on the map = report there (a temporary pin with a "Report here" bubble) ---------- */
let tempPin = null;                                 // { marker, lng, lat }
function pinElement() {
  const el = document.createElement('div'); el.className = 'rpt-pin';
  el.innerHTML = '<div class="rpt-row"><button type="button" class="rpt-bubble rpt-go"></button><button type="button" class="rpt-x"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button></div>'
    + '<svg class="rpt-svg" viewBox="0 0 40 54" width="30" height="41" aria-hidden="true"><ellipse cx="20" cy="50" rx="7" ry="2.6" fill="rgba(0,0,0,.28)"/><path d="M20 2C10.6 2 3 9.4 3 18.6 3 31 20 48 20 48s17-17 17-29.4C37 9.4 29.4 2 20 2z" fill="var(--tc)" stroke="#fff" stroke-width="3"/><circle cx="20" cy="18.5" r="6.2" fill="#fff"/></svg>';
  ['click', 'dblclick', 'mousedown', 'touchstart'].forEach((ev) => el.addEventListener(ev, (e) => e.stopPropagation()));
  el.querySelector('.rpt-go').addEventListener('click', () => { if (tempPin) reportHere(tempPin.lng, tempPin.lat); });
  el.querySelector('.rpt-x').addEventListener('click', () => removeTempPin());
  return el;
}
function renderTempPin() {
  if (!tempPin) return;
  const el = tempPin.marker.getElement();
  el.querySelector('.rpt-go').textContent = t('report.here');
  const x = el.querySelector('.rpt-x'); x.setAttribute('aria-label', t('report.here.x')); x.title = t('report.here.x');
}
function removeTempPin() { if (tempPin) { tempPin.marker.remove(); tempPin = null; } }
function tapReport(ll) {
  if (phase !== 'idle') return;
  if (!inVauban(ll.lng, ll.lat)) { removeTempPin(); toast(t('tap.outside')); return; }
  if (inBlocked(ll.lng, ll.lat)) { removeTempPin(); toast(t('blocked.here')); return; }
  if (tempPin) { tempPin.lng = ll.lng; tempPin.lat = ll.lat; tempPin.marker.setLngLat([ll.lng, ll.lat]); }
  else tempPin = { lng: ll.lng, lat: ll.lat, marker: new maplibregl.Marker({ element: pinElement(), anchor: 'bottom' }).setLngLat([ll.lng, ll.lat]).addTo(map) };
  renderTempPin();
  // keep the pin and its bubble clear of the screen edges and the top bars
  const q = map.project([ll.lng, ll.lat]), w = map.getContainer().clientWidth, h = map.getContainer().clientHeight;
  const dx = q.x < 90 ? 90 - q.x : q.x > w - 90 ? w - 90 - q.x : 0, dy = q.y < 190 ? 190 - q.y : q.y > h - 150 ? h - 150 - q.y : 0;
  if (dx || dy) map.panBy([-dx, -dy], { duration: 250 });
}
// open the form straight on a place (no pin-placing step). now = the person is really there (time is automatic), else the form asks when.
function openFormAt(pt, nowFix) {
  chosen = { lng: pt.lng, lat: pt.lat };
  reportMode = nowFix ? 'now' : 'later'; fix = nowFix; fixState = nowFix ? 'ok' : null; locating = false; locateSeq++;
  direct = true;
  if (view3d) set3d(false);
  openForm();
}
function reportHere(lng, lat) {
  if (phase !== 'idle') return;
  if (!consentOk) { openDialog($('consent')); return; }
  if (!inVauban(lng, lat)) { toast(t('tap.outside')); return; }
  if (inBlocked(lng, lat)) { removeTempPin(); toast(t('blocked.here')); return; }
  // "my location" is on with a position inside Vauban and the tapped place is where the person is: same as "I am here now"
  let nowFix = null;
  if (LOC.on && LOC.fix && LOC.kind === 'in' && LOC.last) {
    const p = snapInside(LOC.last.lng, LOC.last.lat, LOC.last.acc);
    if (p && metres(p, { lng, lat }) <= Math.max(FAR_FROM_FIX_M, LOC.last.acc)) nowFix = { lng: p.lng, lat: p.lat, acc: p.snapped ? Math.max(LOC.last.acc, 30) : LOC.last.acc };
  }
  openFormAt({ lng, lat }, nowFix);
}
function reportFromLocation() {
  if (phase !== 'idle' || !LOC.on || !LOC.fix || LOC.kind !== 'in' || !LOC.last) return;
  if (!consentOk) { openDialog($('consent')); return; }
  const { lng, lat, acc } = LOC.last, p = snapInside(lng, lat, acc);
  if (!p) { toast(t('tap.outside')); return; }
  if (inBlocked(p.lng, p.lat) || inBlocked(lng, lat)) { toast(t('blocked.here')); return; }
  openFormAt({ lng: p.lng, lat: p.lat }, { lng: p.lng, lat: p.lat, acc: p.snapped ? Math.max(acc, 30) : acc });
}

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
  $('when-block').hidden = !later;
  if (later) {
    const today = parisParts(new Date()).date;
    $('when-date').max = today; $('when-date').min = addDays(today, -(MAX_PAST_DAYS - 1));
  }
  if (!document.querySelector('input[name="topic"]:checked')) document.querySelector(`input[name="topic"][value="${formDefault()}"]`).checked = true;
  renderFormTopic(false);
  syncDateField(); syncTimeField(); renderPosNote(); setPhase('form');
  const h = $('sheet-title'); h.tabIndex = -1; $('sheet-body').scrollTop = 0; h.focus({ preventScroll: true });
}
// Back: the same mode, the pin where it was, the answers kept, no new GPS request
function closeForm(backToPick) {
  if (!backToPick || direct) { setPhase('idle'); return; }   // opened straight from the map: closing it goes back to the map
  const mode = reportMode, keep = chosen;
  setPhase('pick'); reportMode = mode; chosen = keep;
  syncCrosshair(); syncPickButtons();
  if (fix && fixState === 'ok' && mode === 'now') showPickDot(fix.lng, fix.lat);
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
    : /blocked area/i.test(m) ? 'err.blocked'
    : /Too many votes/i.test(m) ? 'err.votes'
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
    if (ft !== topic && topic !== 'all') setTopic(ft); else loadHotspots();      // show the map of the topic that was just reported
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
const chat = initChat({ map, t, getLang: () => lang, getTopic: () => topic, setTopic, $ });
function renderSource() {
  $('local-badge').hidden = !useLocal;
  $('local-badge').title = t('local.badge.title');
}
function refreshData() {
  srcSeq++; hideDetail(); noTimeFns = false; tm.disable(); syncTimeRange();
  setHot('hot', emptyFC); setHot('hot2', emptyFC);
  clearObstacles(); areaCount = null; renderCount(); loadHotspots(); loadBlocked();
}
const settings = initSettings({ $, t, store, getLang: () => lang, isLocked: () => !configured, getUseLocal: () => useLocal, getLocalDb,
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
loadBlocked();
syncTimeRange();
if (!consentOk) { $('consent').hidden = false; } else tour.offer();
if (!configured) console.info('No Supabase keys: the app uses the local database.');
