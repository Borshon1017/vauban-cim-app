// Local database: the same calls as the Supabase backend (supabase/01_schema.sql), answered in the browser.
// Used when the Supabase keys are missing or when "Source: local database" is on in Settings.
//
// What it mirrors from the server (keep both in step):
//  - rpc('submit_feedback'), rpc('submit_obstacle'), rpc('get_hotspots'), rpc('get_obstacles'), the categories list
//  - rpc('get_time_range'), rpc('get_hotspots_at'), rpc('get_obstacles_at'), rpc('vote_report'): the time machine and the "Still there?" votes
//    (supabase/15_time_machine_votes.sql). Group keys, the hide rule and the limits are the same; the IP check does not exist here.
//  - checks: Vauban area, topic/answers shape, consent version, rate limit per hour, "remembered" date rules
//  - public map rules: a square of ~50 m shows from the first report (k_threshold 1), the pop-up shows the date and time of the latest report, never an age,
//    comments show right away (no team to review them here). Like the server's p_today / private.settings 'map_today_only',
//    get_hotspots and get_obstacles take p_today (default false): true limits the map to reports sent today (Europe/Paris day);
//    false = all reports, obstacles keep their 30-day window. The switch lives in Settings (main.js), not here.
//  - obstacles (Spots in the app): position rounded to a 10 m grid; the emoji must be in the allow-list (emoji-allow.js)
// Storage: IndexedDB (one document), with an in-memory fallback when the browser blocks storage.
// Rows use the column names of private.feedback and private.obstacles, so an export maps 1:1 to the SQL tables
// (see docs/local-data-format.md). geom is a GeoJSON Point [lon, lat].
//
// Grid: the SQL snaps points in EPSG:2154 (Lambert-93) to a multiple of grid_m metres. Lambert-93 is implemented
// below (the standard two-parallel conic projection on GRS80), so squares fall on the same cells as the server.

import { inVauban } from './vauban.js';
import { CATEGORY_FALLBACK } from './i18n.js';
import { isAllowedEmoji } from './emoji-allow.js';

export const SETTINGS = {                          // mirrors private.settings (new rules: k 1, today only)
  k_threshold: 1, grid_m: 50, max_per_hour: 20, max_past_days: 365, comments_auto_approve: 1,
  obstacles_auto_approve: 1, obstacle_grid_m: 10, max_obstacles_per_hour: 10, obstacle_days: 30, map_today_only: 0,
  vote_no_hide: 1, vote_no_per_hour: 1, vote_yes_per_hour: 20      // "Still there?" votes (supabase/15_time_machine_votes.sql)
};
const TZ = 'Europe/Paris';
const MAX_ROWS = 20000;
const HOUR = 3600000;

/* ---------- Lambert-93 (EPSG:2154) ---------- */
const A = 6378137, F = 1 / 298.257222101, E = Math.sqrt(2 * F - F * F);
const RAD = Math.PI / 180, PHI0 = 46.5 * RAD, PHI1 = 44 * RAD, PHI2 = 49 * RAD, LAM0 = 3 * RAD, X0 = 700000, Y0 = 6600000;
const mf = (p) => Math.cos(p) / Math.sqrt(1 - E * E * Math.sin(p) ** 2);
const tf = (p) => Math.tan(Math.PI / 4 - p / 2) / (((1 - E * Math.sin(p)) / (1 + E * Math.sin(p))) ** (E / 2));
const N = (Math.log(mf(PHI1)) - Math.log(mf(PHI2))) / (Math.log(tf(PHI1)) - Math.log(tf(PHI2)));
const FF = mf(PHI1) / (N * tf(PHI1) ** N);
const RHO0 = A * FF * tf(PHI0) ** N;
export function toL93(lon, lat) {
  const rho = A * FF * tf(lat * RAD) ** N, th = N * (lon * RAD - LAM0);
  return [X0 + rho * Math.sin(th), Y0 + RHO0 - rho * Math.cos(th)];
}
export function fromL93(x, y) {
  const dx = x - X0, dy = RHO0 - (y - Y0), rho = Math.sign(N) * Math.hypot(dx, dy), t = (rho / (A * FF)) ** (1 / N);
  const th = Math.atan2(dx, dy);
  let p = Math.PI / 2 - 2 * Math.atan(t);
  for (let i = 0; i < 8; i++) p = Math.PI / 2 - 2 * Math.atan(t * (((1 - E * Math.sin(p)) / (1 + E * Math.sin(p))) ** (E / 2)));
  return [(th / N + LAM0) / RAD, p / RAD];
}
// ST_SnapToGrid(st_transform(geom, 2154), g) then back to 4326: the cell centre as [lon, lat] plus a cell key
export function snap(lon, lat, g) {
  const [x, y] = toL93(lon, lat), cx = Math.round(x / g), cy = Math.round(y / g);
  const [clon, clat] = fromL93(cx * g, cy * g);
  return { key: cx + ':' + cy, x: Math.round(cx * g), y: Math.round(cy * g), lon: +clon.toFixed(7), lat: +clat.toFixed(7) };   // x, y: Lambert-93 metres of the grid point (used by the group keys)
}

/* ---------- Paris time ---------- */
const dtf = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const parts = (ms) => Object.fromEntries(dtf.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
export const parisDay = (ms) => { const p = parts(ms); return `${p.year}-${p.month}-${p.day}`; };
const parisHour = (ms) => Number(parts(ms).hour);
function parisToMs(ymd, hh, mm = 0) {                // wall-clock time in Paris -> UTC milliseconds
  const [y, m, d] = ymd.split('-').map(Number);
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 2; i++) {
    const p = parts(guess), as = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    guess += Date.UTC(y, m - 1, d, hh, mm) - as;
  }
  return guess;
}
export const dayStartMs = (ms) => parisToMs(parisDay(ms), 0, 0);
const todOfHour = (h) => (h >= 5 && h <= 11 ? 'morning' : h >= 12 && h <= 17 ? 'afternoon' : h >= 18 && h <= 21 ? 'evening' : 'night');

/* ---------- helpers ---------- */
const fail = (message) => { throw new Error(message); };
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16); }));
const round = (v, n) => { const k = 10 ** n; return Math.round(v * k) / k; };
const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const AGES = ['under_18', '18_25', '26_plus'], TODS = ['morning', 'afternoon', 'evening', 'night'], MODES = ['walk', 'bike', 'scooter', 'bus', 'metro', 'car'];
const FEELINGS = { safety: ['unsafe', 'hard', 'good'], crowd: ['crowded', 'busy', 'calm'] };
const EFFECTS = ['slow_down', 'change_route', 'avoid', 'switch_mode', 'on_road', 'no_effect'];
const CATS = CATEGORY_FALLBACK.map(([code, label, label_fr, topic], i) => ({ code, label, label_fr, topic, sort_order: i + 1 }));

/* ---------- storage: IndexedDB, or memory when blocked ---------- */
function idbStore() {
  const open = () => new Promise((res, rej) => {
    if (typeof indexedDB === 'undefined') return rej(new Error('no idb'));
    let q; try { q = indexedDB.open('vauban-local', 1); } catch (e) { return rej(e); }
    q.onupgradeneeded = () => q.result.createObjectStore('kv');
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); q.onblocked = () => rej(new Error('blocked'));
    setTimeout(() => rej(new Error('timeout')), 4000);
  });
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const tx = db.transaction('kv', mode), r = fn(tx.objectStore('kv'));
      tx.oncomplete = () => { db.close(); res(r && r.result); }; tx.onerror = () => { db.close(); rej(tx.error); }; tx.onabort = () => { db.close(); rej(tx.error); };
    });
  };
  return { get: (k) => run('readonly', (s) => s.get(k)), set: (k, v) => run('readwrite', (s) => s.put(v, k)) };
}

/* ---------- the database ---------- */
export function createLocalDb({ store, demoUrl } = {}) {
  let state = { meta: { seeded: false }, feedback: [], obstacles: [], votes: [] };
  let persistent = true;
  const idb = idbStore();
  const kv = { get(k) { try { return store ? store.get(k) : null; } catch { return null; } }, set(k, v) { try { store && store.set(k, v); } catch { /* blocked */ } } };

  // anonymous id of this browser (like auth.uid() on the server); kept in storage when possible
  let sid = kv.get('local-sid');
  if (!isUuid(sid)) { sid = uuid(); kv.set('local-sid', sid); }

  let saving = Promise.resolve();
  const persist = () => { saving = saving.then(() => idb.set('db', JSON.stringify(state))).then(() => { persistent = true; }, () => { persistent = false; }); return saving; };

  async function seedDemo() {
    let demo = null;
    try { const r = await fetch(demoUrl || (import.meta.env.BASE_URL + 'data/demo-db.json'), { cache: 'no-cache' }); if (r.ok) demo = await r.json(); } catch { /* offline: stays empty */ }
    if (!demo || !Array.isArray(demo.feedback)) return { feedback: [], obstacles: [] };
    const now = Date.now(), start = dayStartMs(now), span = Math.max(60000, now - start - 60000);
    // "f" (0 to 1) places a row between demo.since (first day of data collection) and today, at hour "h" (Paris);
    // a time later than now today is squeezed into the part of today already gone. Older demo files use "t" (0 to 1 into today).
    const since = /^\d{4}-\d{2}-\d{2}$/.test(demo.since || '') ? parisToMs(demo.since, 12) : start;
    const nDays = Math.max(0, Math.round((start + 12 * 3600000 - since) / 86400000));
    const when = (r) => {
      if (r.f == null) return Math.round(start + (Number(r.t) || 0.5) * span);
      const f = Math.min(1, Math.max(0, Number(r.f) || 0)), back = Math.round((1 - f) * nDays);
      const h = Math.min(23.99, Math.max(0, Number(r.h) || 12)), day = parisDay(now - back * 86400000);
      const ms = parisToMs(day, Math.floor(h), Math.floor((h % 1) * 60));
      return ms < now - 60000 ? ms : Math.round(start + (h / 24) * span);
    };
    const stamp = (r) => { const ms = when(r), iso = new Date(ms).toISOString(); const { t, f, h, ...row } = r; return { ...row, created_at: iso, occurred_at: iso, time_of_day: todOfHour(parisHour(ms)) }; };
    return { feedback: demo.feedback.map(stamp), obstacles: (demo.obstacles || []).map(stamp) };
  }
  const allRows = () => [...state.feedback, ...state.obstacles];
  const staleDemo = () => {                         // only demo rows, none sent today: they would not show any more
    const all = allRows(), today = parisDay(Date.now());
    return all.length > 0 && all.every((r) => r.is_demo) && !all.some((r) => parisDay(Date.parse(r.created_at)) === today);
  };
  async function resetDemo() {
    const d = await seedDemo();
    state = { meta: { seeded: true }, feedback: d.feedback, obstacles: d.obstacles, votes: [] };
    await persist();
  }

  const ready = (async () => {
    try { const raw = await idb.get('db'); if (raw) { const o = JSON.parse(raw); if (o && Array.isArray(o.feedback) && Array.isArray(o.obstacles)) state = { meta: o.meta || { seeded: true }, feedback: o.feedback, obstacles: o.obstacles, votes: Array.isArray(o.votes) ? o.votes : [] }; } }
    catch { persistent = false; }
    // first use, or only demo rows from an earlier day: start from today's demo data (a person's own rows are never replaced)
    if ((!state.meta.seeded && allRows().length === 0) || staleDemo()) await resetDemo();
    else if (!state.meta.seeded) { state.meta.seeded = true; await persist(); }
  })();

  /* ----- server functions ----- */
  const recent = (rows, now) => rows.filter((r) => r.session_id === sid && Date.parse(r.created_at) > now - HOUR).length;

  // when did it happen (private.resolve_when): returns { occ (ms), tod }
  function resolveWhen(source, date, tod, time, now) {
    if (source === 'here_now') return { occ: now, tod: todOfHour(parisHour(now)) };
    if (!date || (!tod && !time)) fail('Please say when this happened');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('Please say when this happened');
    let occ, t;
    if (time) {
      const m = /^(\d{2}):(\d{2})/.exec(time); if (!m) fail('Please say when this happened');
      occ = parisToMs(date, +m[1], +m[2]); t = todOfHour(+m[1]);
      if (occ > now) fail('That time is in the future');
    } else {
      if (!TODS.includes(tod)) fail('Invalid time of day');
      const mid = { morning: 8, afternoon: 14, evening: 19, night: 23 }, from = { morning: 5, afternoon: 12, evening: 18, night: 22 };
      occ = parisToMs(date, mid[tod]);
      if (occ > now) { if (parisToMs(date, from[tod]) <= now) occ = now; else fail('That time is in the future'); }
      t = tod;
    }
    if (occ < now - SETTINGS.max_past_days * 86400000) fail('That date is too long ago');
    return { occ, tod: t };
  }
  function checkPoint(lat, lon) {
    if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) fail('Invalid location');
  }

  async function submitFeedback(a) {
    const now = Date.now();
    checkPoint(a.p_lat, a.p_lon);
    const source = a.p_source ?? 'here_now', topic = a.p_topic ?? 'safety', ans = a.p_answers ?? null;
    if (!['here_now', 'remembered'].includes(source)) fail('Invalid report type');
    if (!['safety', 'crowd'].includes(topic)) fail('Invalid topic');
    let score, feeling = a.p_feeling ?? null, category = a.p_category ?? null, clean = null, mode = null;
    if (ans !== null) {
      if (typeof ans !== 'object' || Array.isArray(ans)) fail('Invalid answers');
      if (topic === 'safety') {
        if (ans.feeling !== undefined) {                       // new answers: one direct feeling (1 unpleasant, 2 neutral, 3 pleasant) + the items noticed
          if (!Number.isInteger(ans.feeling) || ans.feeling < 1 || ans.feeling > 3) fail('Invalid answers');
          const nt = ans.notice;
          if (!Array.isArray(nt) || nt.length < 1 || nt.length > 8 || nt.some((k) => typeof k !== 'string') || new Set(nt).size !== nt.length) fail('Invalid answers');
          for (const k of nt) if (!CATS.some((c) => c.code === k && c.topic === 'safety')) fail('Invalid category for this topic');
          score = ans.feeling; category = nt[0]; clean = { feeling: score, notice: nt };
        } else {                                               // older answers: each item rated 1..5, still accepted
          const pr = ans.problems;
          if (!pr || typeof pr !== 'object' || Array.isArray(pr)) fail('Invalid answers');
          const keys = Object.keys(pr);
          if (keys.length < 1 || keys.length > 8) fail('Invalid answers');
          for (const k of keys) {
            if (!CATS.some((c) => c.code === k && c.topic === 'safety')) fail('Invalid category for this topic');
            if (!Number.isInteger(pr[k]) || pr[k] < 1 || pr[k] > 5) fail('Invalid rating');
          }
          const avg = keys.reduce((s, k) => s + pr[k], 0) / keys.length;
          score = avg < 2.5 ? 1 : avg < 3.5 ? 2 : 3;
          category = [...keys].sort((x, y) => pr[x] - pr[y] || (x < y ? -1 : 1))[0];
          clean = { problems: pr };
        }
        feeling = ['unsafe', 'hard', 'good'][score - 1];
        if (ans.modes != null) {
          if (!Array.isArray(ans.modes) || ans.modes.length > 6 || ans.modes.some((m) => !MODES.includes(m))) fail('Invalid answers');
          clean.modes = ans.modes; mode = ans.modes[0] ?? null;
        }
      } else {
        if (![5, 20, 50, 100, 150].includes(ans.count)) fail('Invalid answers');
        if (ans.difficulty != null && !(Number.isInteger(ans.difficulty) && ans.difficulty >= 1 && ans.difficulty <= 5)) fail('Invalid answers');
        score = ans.count <= 20 ? 3 : ans.count === 50 ? 2 : 1;
        feeling = ['crowded', 'busy', 'calm'][score - 1]; category = 'crowd_general';
        clean = { count: ans.count };
        if (typeof ans.difficulty === 'number') clean.difficulty = ans.difficulty;
        if (ans.peak != null) { if (!TODS.includes(ans.peak)) fail('Invalid answers'); clean.peak = ans.peak; }
        if (ans.effects != null) {
          if (!Array.isArray(ans.effects) || ans.effects.length > 6 || ans.effects.some((e) => !EFFECTS.includes(e))) fail('Invalid answers');
          clean.effects = ans.effects;
        }
      }
    } else {
      if (!feeling || !category) fail('Invalid answers');
      if (!FEELINGS[topic].includes(feeling)) fail('Invalid feeling for this topic');
      if (!CATS.some((c) => c.code === category && c.topic === topic)) fail('Invalid category for this topic');
      score = { unsafe: 1, crowded: 1, hard: 2, busy: 2 }[feeling] || 3; mode = a.p_travel_mode ?? null;
    }
    if (!AGES.includes(a.p_age_group)) fail('Invalid answers');
    if (!a.p_consent_version || String(a.p_consent_version).length > 20) fail('Consent required');
    if (!inVauban(a.p_lon, a.p_lat)) fail('This location is outside the Vauban area');
    if (recent(state.feedback, now) >= SETTINGS.max_per_hour) fail('Too many reports, please try again later');
    const w = resolveWhen(source, a.p_occurred_date, a.p_time_of_day, a.p_occurred_time, now);
    const text = typeof a.p_improvement === 'string' ? a.p_improvement.trim().slice(0, 300) : '';
    const row = {
      id: uuid(), geom: { type: 'Point', coordinates: [a.p_lon, a.p_lat] }, age_group: a.p_age_group, topic, feeling, score, category, source,
      occurred_at: new Date(w.occ).toISOString(), travel_mode: mode, time_of_day: w.tod, avoids_place: a.p_avoids_place ?? null,
      improvement: text || null, accuracy_m: source === 'here_now' && a.p_accuracy_m >= 0 && a.p_accuracy_m <= 5000 ? a.p_accuracy_m : null,
      consent_version: a.p_consent_version, session_id: sid, status: 'approved', answers: clean,
      comment_status: SETTINGS.comments_auto_approve ? 'approved' : 'pending', is_demo: false, created_at: new Date(now).toISOString()
    };
    state.feedback.push(row); await persist();
    return row.id;
  }

  async function submitObstacle(a) {
    const now = Date.now();
    checkPoint(a.p_lat, a.p_lon);
    const source = a.p_source ?? 'here_now';
    if (!['here_now', 'remembered'].includes(source)) fail('Invalid report type');
    if (!AGES.includes(a.p_age_group)) fail('Invalid answers');
    const e = a.p_emoji;
    if (typeof e !== 'string' || e.length < 1 || e.length > 12 || /[\p{L}\p{N}\s<>&"']/u.test(e) || /^[\u0001-\u007f]*$/.test(e) || !isAllowedEmoji(e)) fail('Invalid emoji');   // only the allow-list (src/emoji-allow.js = private.allowed_emoji)
    if (!a.p_consent_version || String(a.p_consent_version).length > 20) fail('Consent required');
    if (!inVauban(a.p_lon, a.p_lat)) fail('This location is outside the Vauban area');
    if (recent(state.obstacles, now) >= SETTINGS.max_obstacles_per_hour) fail('Too many reports, please try again later');
    const w = resolveWhen(source, a.p_occurred_date, a.p_time_of_day, a.p_occurred_time, now);
    const row = {
      id: uuid(), geom: { type: 'Point', coordinates: [a.p_lon, a.p_lat] }, emoji: e, age_group: a.p_age_group, source, occurred_at: new Date(w.occ).toISOString(), time_of_day: w.tod,
      accuracy_m: source === 'here_now' && a.p_accuracy_m >= 0 && a.p_accuracy_m <= 5000 ? a.p_accuracy_m : null, status: SETTINGS.obstacles_auto_approve ? 'approved' : 'pending',
      consent_version: a.p_consent_version, session_id: sid, is_demo: false, created_at: new Date(now).toISOString()
    };
    state.obstacles.push(row); await persist();
    return row.id;
  }

  const todayWanted = (p) => p === true || SETTINGS.map_today_only === 1;
  const visible = (r, today, only) => !only || parisDay(Date.parse(r.created_at)) === today;

  function getHotspots(topic, pToday) {
    const only = todayWanted(pToday), today = parisDay(Date.now()), tp = topic || 'safety', cells = new Map();
    for (const r of state.feedback) {
      if (r.status !== 'approved' || r.topic !== tp || !visible(r, today, only)) continue;
      const [lon, lat] = r.geom.coordinates;
      if (!inVauban(lon, lat)) continue;                 // imported files may hold rows outside the district
      const c = snap(lon, lat, SETTINGS.grid_m);
      let g = cells.get(c.key); if (!g) cells.set(c.key, (g = { c, rows: [] })); g.rows.push(r);
    }
    const features = [];
    for (const { c, rows } of cells.values()) {
      if (new Set(rows.map((r) => r.session_id)).size < SETTINGS.k_threshold) continue;
      const avg = (xs) => xs.reduce((s, v) => s + v, 0) / xs.length;
      const counts = rows.map((r) => r.answers && r.answers.count).filter((v) => typeof v === 'number');
      const diffs = rows.map((r) => r.answers && r.answers.difficulty).filter((v) => typeof v === 'number');
      const tally = {}; rows.forEach((r) => { tally[r.category] = (tally[r.category] || 0) + 1; });
      const top = Object.keys(tally).sort((x, y) => tally[y] - tally[x] || (x < y ? -1 : 1))[0];
      const comments = rows.filter((r) => r.comment_status === 'approved' && r.improvement).sort((x, y) => (x.created_at < y.created_at ? 1 : -1)).slice(0, 3).map((r) => r.improvement);
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [c.lon, c.lat] }, properties: {
        reports: rows.length, avg_score: round(avg(rows.map((r) => r.score)), 2), top_category: top,
        avg_count: counts.length ? Math.round(avg(counts)) : null, avg_difficulty: diffs.length ? round(avg(diffs), 1) : null, comments } });
    }
    return { type: 'FeatureCollection', features };
  }

  function getObstacles(pToday) {
    const only = todayWanted(pToday), today = parisDay(Date.now()), cells = new Map();
    for (const r of state.obstacles) {
      if (r.status !== 'approved' || !visible(r, today, only)) continue;
      if (!only && Date.parse(r.occurred_at) <= Date.now() - SETTINGS.obstacle_days * 86400000) continue;
      const [lon, lat] = r.geom.coordinates;
      if (!inVauban(lon, lat)) continue;
      const c = snap(lon, lat, SETTINGS.obstacle_grid_m), key = c.key + '|' + r.emoji;
      let g = cells.get(key); if (!g) cells.set(key, (g = { c, emoji: r.emoji, reports: 0, last: 0 }));
      g.reports++; g.last = Math.max(g.last, Date.parse(r.occurred_at));
    }
    const list = [...cells.values()].sort((x, y) => y.last - x.last).slice(0, 500);
    return { type: 'FeatureCollection', features: list.map((g) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [g.c.lon, g.c.lat] },
      properties: { emoji: g.emoji, reports: g.reports, last_at: new Date(g.last).toISOString() } })) };
  }


  /* ----- time machine, "Still there?" votes (supabase/15_time_machine_votes.sql) ----- */
  // group keys: 'safety:703300:7059650' (square, grid_m) and 'spot:703305:7059655:<emoji without U+FE0F>' (obstacle grid + emoji)
  const noVs = (e) => String(e).replace(/️/g, '');
  const cellKey = (topic, c) => `${topic}:${c.x}:${c.y}`;
  const spotKey = (emoji, c) => `spot:${c.x}:${c.y}:${noVs(emoji)}`;
  // hidden when enough "No" votes made at or before tTo came AFTER the report happened (a past window ignores later votes)
  const hidden = (r, key, tTo) => state.votes.filter((v) => v.group_key === key && v.still === false && Date.parse(v.created_at) <= tTo && Date.parse(v.created_at) > Date.parse(r.occurred_at)).length >= SETTINGS.vote_no_hide;
  const inWindow = (r, from, to) => { const o = Date.parse(r.occurred_at); return (from == null || o >= from) && o <= to; };
  const ms = (v, dflt) => { if (v == null) return dflt; const n = Date.parse(v); if (isNaN(n)) fail('Invalid time'); return n; };

  function getTimeRange() {
    const all = [...state.feedback, ...state.obstacles].filter((r) => r.status !== 'rejected').map((r) => Date.parse(r.occurred_at)).filter((n) => !isNaN(n));
    return parisDay(all.length ? Math.min(...all) : Date.now());
  }

  function getHotspotsAt(topic, pFrom, pTo) {
    const from = ms(pFrom, null), to = ms(pTo, Date.now()), tp = topic || 'safety', cells = new Map();
    for (const r of state.feedback) {
      if (r.status !== 'approved' || r.topic !== tp || !inWindow(r, from, to)) continue;
      const [lon, lat] = r.geom.coordinates;
      if (!inVauban(lon, lat)) continue;
      const c = snap(lon, lat, SETTINGS.grid_m), key = cellKey(tp, c);
      if (hidden(r, key, to)) continue;
      let g = cells.get(key); if (!g) cells.set(key, (g = { c, key, rows: [] })); g.rows.push(r);
    }
    const features = [];
    for (const { c, key, rows } of cells.values()) {
      if (new Set(rows.map((r) => r.session_id)).size < SETTINGS.k_threshold) continue;
      const avg = (xs) => xs.reduce((s, v) => s + v, 0) / xs.length;
      const counts = rows.map((r) => r.answers && r.answers.count).filter((v) => typeof v === 'number');
      const diffs = rows.map((r) => r.answers && r.answers.difficulty).filter((v) => typeof v === 'number');
      const tally = {}; rows.forEach((r) => { tally[r.category] = (tally[r.category] || 0) + 1; });
      const top = Object.keys(tally).sort((x, y) => tally[y] - tally[x] || (x < y ? -1 : 1))[0];
      const comments = rows.filter((r) => r.comment_status === 'approved' && r.improvement).sort((x, y) => (x.created_at < y.created_at ? 1 : -1)).slice(0, 3).map((r) => r.improvement);
      const times = rows.map((r) => Date.parse(r.occurred_at));
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [c.lon, c.lat] }, properties: {
        reports: rows.length, avg_score: round(avg(rows.map((r) => r.score)), 2), top_category: top,
        avg_count: counts.length ? Math.round(avg(counts)) : null, avg_difficulty: diffs.length ? round(avg(diffs), 1) : null, comments,
        group_key: key, last_at: new Date(Math.max(...times)).toISOString(), first_at: new Date(Math.min(...times)).toISOString() } });
    }
    return { type: 'FeatureCollection', features };
  }

  function getObstaclesAt(pFrom, pTo) {
    const from = ms(pFrom, null), to = ms(pTo, Date.now()), cells = new Map();
    for (const r of state.obstacles) {
      if (r.status !== 'approved' || !inWindow(r, from, to)) continue;
      if (Date.parse(r.occurred_at) <= to - SETTINGS.obstacle_days * 86400000) continue;      // 30 days counted back from the end of the window
      const [lon, lat] = r.geom.coordinates;
      if (!inVauban(lon, lat)) continue;
      const c = snap(lon, lat, SETTINGS.obstacle_grid_m), gk = spotKey(r.emoji, c);
      if (hidden(r, gk, to)) continue;
      const key = c.key + '|' + r.emoji;
      let g = cells.get(key); if (!g) cells.set(key, (g = { c, emoji: r.emoji, gk, reports: 0, last: 0, first: Infinity }));
      const o = Date.parse(r.occurred_at); g.reports++; g.last = Math.max(g.last, o); g.first = Math.min(g.first, o);
    }
    const list = [...cells.values()].sort((x, y) => y.last - x.last).slice(0, 500);
    return { type: 'FeatureCollection', features: list.map((g) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [g.c.lon, g.c.lat] },
      properties: { emoji: g.emoji, reports: g.reports, last_at: new Date(g.last).toISOString(), first_at: new Date(g.first).toISOString(), group_key: g.gk } })) };
  }

  // same checks as public.vote_report (the IP part does not exist here). Returns true when recorded, false for a repeat within 24 h.
  async function voteReport(a) {
    const key = a.p_group_key, still = a.p_still, now = Date.now();
    if (typeof still !== 'boolean') fail('Invalid vote');
    if (typeof key !== 'string' || key.length > 60 || /[\u0000-\u001f<>&"']/.test(key)) fail('Invalid group');
    let kind, topic = null, found = false;
    const m1 = /^(safety|crowd):(-?\d{1,9}):(-?\d{1,9})$/.exec(key), m2 = /^spot:(-?\d{1,9}):(-?\d{1,9}):(.{1,12})$/u.exec(key);
    if (m1) {
      kind = 'cell'; topic = m1[1];
      found = state.feedback.some((r) => { if (r.status !== 'approved' || r.topic !== topic) return false; const [lon, lat] = r.geom.coordinates; return inVauban(lon, lat) && cellKey(topic, snap(lon, lat, SETTINGS.grid_m)) === key; });
    } else if (m2) {
      kind = 'spot';
      found = state.obstacles.some((r) => { if (r.status !== 'approved') return false; const [lon, lat] = r.geom.coordinates; return inVauban(lon, lat) && spotKey(r.emoji, snap(lon, lat, SETTINGS.obstacle_grid_m)) === key; });
    } else fail('Invalid group');
    if (!found) fail('Invalid group');
    if (state.votes.some((v) => v.session_id === sid && v.group_key === key && Date.parse(v.created_at) > now - 24 * HOUR)) return false;
    const mine = state.votes.filter((v) => v.session_id === sid && v.still === still && Date.parse(v.created_at) > now - HOUR).length;
    if (mine >= (still ? SETTINGS.vote_yes_per_hour : SETTINGS.vote_no_per_hour)) fail('Too many votes');
    state.votes.push({ id: uuid(), group_key: key, kind, topic, still, session_id: sid, created_at: new Date(now).toISOString() });
    await persist();
    return true;
  }

  // blocked areas are set by the admin on the server; locally there are none. In dev only, a test can inject some:
  // localStorage 'dev-blocked' = JSON [[ [lng,lat], ... ], ...] (one ring per area).
  function blockedAreas() {
    if (!import.meta.env.DEV) return [];
    try {
      const rings = JSON.parse(localStorage.getItem('dev-blocked') || '[]');
      return rings.map((ring, i) => ({ id: i + 1, polygon: { type: 'Polygon', coordinates: [ring] } }));
    } catch { return []; }
  }

  const FUNCS = { submit_feedback: submitFeedback, submit_obstacle: submitObstacle, get_hotspots: (a) => getHotspots(a.p_topic, a.p_today), get_obstacles: (a) => getObstacles(a.p_today),
    get_blocked_areas: () => blockedAreas(),
    get_time_range: () => getTimeRange(), get_hotspots_at: (a) => getHotspotsAt(a.p_topic, a.p_from, a.p_to), get_obstacles_at: (a) => getObstaclesAt(a.p_from, a.p_to), vote_report: voteReport };
  // same shape as supabase.rpc(): resolves { data, error } and never rejects
  async function rpc(name, args = {}) {
    await ready;
    try {
      if (!FUNCS[name]) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function ' + name } };
      return { data: await FUNCS[name](args || {}), error: null };
    } catch (e) { return { data: null, error: { message: e.message } }; }
  }

  /* ----- export / import ----- */
  const FB_COLS = ['id', 'geom', 'age_group', 'topic', 'feeling', 'score', 'category', 'source', 'occurred_at', 'travel_mode', 'time_of_day', 'avoids_place', 'improvement', 'accuracy_m',
    'consent_version', 'session_id', 'status', 'answers', 'comment_status', 'is_demo', 'created_at'];
  const OB_COLS = ['id', 'geom', 'emoji', 'age_group', 'source', 'occurred_at', 'time_of_day', 'accuracy_m', 'status', 'consent_version', 'session_id', 'is_demo', 'created_at'];
  const pickCols = (r, cols) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null]));
  async function exportData() {
    await ready;
    return { format: 'vauban-cim-local-data', version: 1, exported_at: new Date().toISOString(), tables: { feedback: 'private.feedback', obstacles: 'private.obstacles' },
      feedback: state.feedback.map((r) => pickCols(r, FB_COLS)), obstacles: state.obstacles.map((r) => pickCols(r, OB_COLS)) };
  }

  const okTime = (v) => typeof v === 'string' && !isNaN(Date.parse(v));
  const okGeom = (g) => g && g.type === 'Point' && Array.isArray(g.coordinates) && g.coordinates.length >= 2 && g.coordinates.every((n) => typeof n === 'number' && isFinite(n))
    && g.coordinates[0] >= 2.9 && g.coordinates[0] <= 3.2 && g.coordinates[1] >= 50.5 && g.coordinates[1] <= 50.8;
  function cleanFeedback(r) {
    if (!r || typeof r !== 'object' || !isUuid(r.id) || !okGeom(r.geom) || !AGES.includes(r.age_group) || !['safety', 'crowd'].includes(r.topic) || !(FEELINGS[r.topic] || []).includes(r.feeling)) return null;
    if (![1, 2, 3].includes(r.score) || !CATS.some((c) => c.code === r.category) || !['here_now', 'remembered'].includes(r.source) || !okTime(r.occurred_at) || !okTime(r.created_at)) return null;
    if (!isUuid(r.session_id) || typeof r.consent_version !== 'string' || r.consent_version.length > 20 || !['approved', 'rejected'].includes(r.status) || !['pending', 'approved', 'rejected'].includes(r.comment_status)) return null;
    if (r.improvement != null && (typeof r.improvement !== 'string' || r.improvement.length > 300)) return null;
    if (r.answers != null && (typeof r.answers !== 'object' || Array.isArray(r.answers))) return null;
    if (r.travel_mode != null && !MODES.includes(r.travel_mode)) return null;
    if (r.time_of_day != null && !TODS.includes(r.time_of_day)) return null;
    return { ...pickCols(r, FB_COLS), score: r.score, is_demo: Boolean(r.is_demo), avoids_place: r.avoids_place == null ? null : Boolean(r.avoids_place),
      accuracy_m: typeof r.accuracy_m === 'number' ? r.accuracy_m : null, geom: { type: 'Point', coordinates: [r.geom.coordinates[0], r.geom.coordinates[1]] } };
  }
  function cleanObstacle(r) {
    if (!r || typeof r !== 'object' || !isUuid(r.id) || !okGeom(r.geom) || !AGES.includes(r.age_group) || typeof r.emoji !== 'string' || r.emoji.length < 1 || r.emoji.length > 12
      || /[\p{L}\p{N}\s<>&"']/u.test(r.emoji) || !['here_now', 'remembered'].includes(r.source) || !okTime(r.occurred_at) || !okTime(r.created_at) || !['approved', 'pending', 'rejected'].includes(r.status)
      || !isUuid(r.session_id) || typeof r.consent_version !== 'string' || r.consent_version.length > 20) return null;
    if (r.time_of_day != null && !TODS.includes(r.time_of_day)) return null;
    return { ...pickCols(r, OB_COLS), is_demo: Boolean(r.is_demo), accuracy_m: typeof r.accuracy_m === 'number' ? r.accuracy_m : null, geom: { type: 'Point', coordinates: [r.geom.coordinates[0], r.geom.coordinates[1]] } };
  }
  // check an imported object. Returns { ok, feedback, obstacles, skipped } or { ok: false, reason }
  function validateImport(o) {
    if (!o || typeof o !== 'object' || o.format !== 'vauban-cim-local-data' || o.version !== 1) return { ok: false, reason: 'format' };
    if (!Array.isArray(o.feedback) || !Array.isArray(o.obstacles || [])) return { ok: false, reason: 'format' };
    const fb = o.feedback, ob = o.obstacles || [];
    if (fb.length + ob.length > MAX_ROWS) return { ok: false, reason: 'size' };
    const feedback = fb.map(cleanFeedback).filter(Boolean), obstacles = ob.map(cleanObstacle).filter(Boolean);
    const skipped = fb.length + ob.length - feedback.length - obstacles.length;
    if (!feedback.length && !obstacles.length && skipped > 0) return { ok: false, reason: 'rows' };
    return { ok: true, feedback, obstacles, skipped };
  }
  async function importData(v, mode) {              // v comes from validateImport; mode: 'merge' (by id) or 'replace'
    await ready;
    if (mode === 'replace') { state.feedback = []; state.obstacles = []; }
    const merge = (list, rows) => { const have = new Set(list.map((r) => r.id)); rows.forEach((r) => { if (!have.has(r.id)) { list.push(r); have.add(r.id); } }); };
    merge(state.feedback, v.feedback); merge(state.obstacles, v.obstacles);
    state.meta.seeded = true;
    await persist();
    return { feedback: state.feedback.length, obstacles: state.obstacles.length };
  }

  async function categories() {
    return { data: CATS.map(({ code, label, label_fr, topic }) => ({ code, label, label_fr, topic })), error: null };
  }
  return {
    local: true, ready, rpc, categories, ensureSession: async () => ({ user: { id: sid } }),
    exportData, validateImport, importData, resetDemo,
    stats: async () => { await ready; return { feedback: state.feedback.length, obstacles: state.obstacles.length, persistent }; }
  };
}
