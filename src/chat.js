// "Ask the map": a chat panel that talks to the agent (agent/ folder) and highlights the places it mentions.
// The agent only reads public data (the same squares and approved comments as the map), so it can sit in the menu.
// The conversation stays in memory: nothing is stored in the browser or sent anywhere else.

import { cfg } from './config.js';
import { byoHeaders } from './byo-key.js';
import { ALL_SHIFT, ALL_SCALE, hotScaled } from './report-icons.js';

const agentUrl = () => (cfg.agentUrl || '').replace(/\/$/, '');   // the built-in VITE_AGENT_URL
const MAX_LEN = 500;
const SUGGESTIONS = ['chat.s1', 'chat.s2', 'chat.s3'];

const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// French typography from the model: narrow no-break spaces (U+202F) between every word of an address squeeze the words together
// ("31RueColson") and stop lines from wrapping. Keep a no-break space only before : ; ! ? % and », use a plain space elsewhere.
const tidy = (x) => String(x).replace(/[\u202f\u00a0]+(?![:;!?%»])/g, ' ').replace(/\u2011/g, '-').replace(/\r/g, '');

// The model answers in short plain text: paragraphs, line breaks, "- " or "1. " lists and the odd **bold**.
// Built with DOM nodes and textContent only (nothing from the answer is ever parsed as HTML), so it is safe by construction.
function inline(parent, text) {
  text.split(/\*\*(.+?)\*\*/g).forEach((part, i) => {
    if (!part) return;
    if (i % 2) { const b = document.createElement('b'); b.textContent = part.replace(/\*\*/g, ''); parent.appendChild(b); }
    else parent.appendChild(document.createTextNode(part.replace(/\*\*/g, '')));
  });
}
export function format(text) {
  const out = document.createDocumentFragment();
  let para = null, list = null, listType = '';
  const flush = () => { para = null; list = null; listType = ''; };
  for (const raw of tidy(text).split('\n')) {
    const line = raw.replace(/^\s*#{1,6}\s+/, '').trim();
    if (!line) { flush(); continue; }
    const item = line.match(/^(?:([-•*])|(\d+)[.)])\s+(.*)/);
    if (item) {
      const type = item[1] ? 'ul' : 'ol';
      if (!list || listType !== type) { list = document.createElement(type); listType = type; para = null; out.appendChild(list); }
      const li = document.createElement('li'); inline(li, item[3]); list.appendChild(li);
      continue;
    }
    if (list && /^\s/.test(raw)) { const li = list.lastChild; li.appendChild(document.createTextNode(' ')); inline(li, line); continue; }   // an indented line goes on with the item
    list = null; listType = '';
    if (!para) { para = document.createElement('p'); out.appendChild(para); } else para.appendChild(document.createElement('br'));
    inline(para, line);
  }
  return out;
}

export function initChat({ map, t, getLang, getTopic = () => 'safety', setTopic = () => {}, $ }) {
  const btn = $('btn-chat'), panel = $('chat'), log = $('chat-log'), form = $('chat-form'), input = $('chat-in'), sugg = $('chat-sugg');
  btn.hidden = true;                                         // shown by setEnabled()

  const history = [];            // {role: 'user' | 'assistant', content}
  let busy = false;

  /* ---------- map highlights ---------- */
  const empty = { type: 'FeatureCollection', features: [] };
  // A reported square is drawn as an icon (see styleHot in main.js): the ring follows the same rules, so it surrounds that icon.
  // Same size expression (reports and zoom) plus a margin, and in the "All" topic the same smaller size and the same sideways shift
  // (Safety to the left of the square centre, Crowd to the right). Anything else (a lamp, a crossing...) gets a small ring on its point.
  const RING_MARGIN = 5;                                     // pixels between the icon's white border and the ring
  const RING_PAINT = { 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-width': 3, 'circle-stroke-color': '#111214' };
  const isSq = ['==', ['get', 'kind'], 'hotspot'];
  function styleRing() {
    if (!map.getLayer('agent-hl-safety')) return;
    const all = getTopic() === 'all', k = all ? ALL_SCALE : 1;
    for (const [id, dx] of [['safety', -ALL_SHIFT], ['crowd', ALL_SHIFT]]) {
      map.setPaintProperty(`agent-hl-${id}`, 'circle-radius', hotScaled(k, (d) => d / 2 + RING_MARGIN));
      map.setPaintProperty(`agent-hl-${id}`, 'circle-translate', all ? [dx, 0] : [0, 0]);
    }
  }
  function ensureLayer() {
    if (map.getSource('agent-hl')) return;
    map.addSource('agent-hl', { type: 'geojson', data: empty });
    for (const id of ['safety', 'crowd']) {
      map.addLayer({ id: `agent-hl-${id}`, type: 'circle', source: 'agent-hl', filter: ['all', isSq, ['==', ['get', 't'], id]], paint: { ...RING_PAINT, 'circle-radius': 20 } });
    }
    map.addLayer({ id: 'agent-hl-ring', type: 'circle', source: 'agent-hl', filter: ['!', isSq],
      paint: { ...RING_PAINT, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 9, 17, 22] } });
    styleRing();
  }
  // squares carry t (safety or crowd) and reports; an older agent does not send them, so read them from the id and the label
  function withSquareInfo(fc) {
    const features = (fc && fc.features || []).map((f) => {
      const p = f.properties || {};
      if (p.kind !== 'hotspot') return f;
      const n = Number(p.reports) || Number((/(\d+) reports?/.exec(p.label || '') || [])[1]) || 1;
      return { ...f, properties: { ...p, t: p.t || (String(p.id || f.id).startsWith('c') ? 'crowd' : 'safety'), reports: n } };
    });
    return { type: 'FeatureCollection', features };
  }
  function highlight(fc) {
    // right after a 3D switch or a fly-to the map is still loading: wait for it to settle, then draw
    if (!map.isStyleLoaded()) { map.once('idle', () => highlight(fc)); return; }
    ensureLayer();
    fc = fc && fc.features ? withSquareInfo(fc) : empty;
    // the map must show the icons the ring goes around: switch to the topic of the squares (or to "All" when both kinds are listed)
    const kinds = new Set(fc.features.filter((f) => f.properties.kind === 'hotspot').map((f) => f.properties.t));
    if (kinds.size && !(getTopic() === 'all' || (kinds.size === 1 && kinds.has(getTopic())))) setTopic(kinds.size === 1 ? [...kinds][0] : 'all');
    styleRing();
    map.getSource('agent-hl').setData(fc);
    const pts = fc.features.map((f) => f.geometry.coordinates);
    if (!pts.length) return;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const wide = window.matchMedia('(min-width:800px)').matches;
    const pad = wide ? { top: 120, bottom: 80, left: 60, right: panel.offsetWidth + 60 }
                     : { top: 110, bottom: panel.offsetHeight + 40, left: 40, right: 40 };
    map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: pad, maxZoom: Math.min(17, map.getMaxZoom()), duration: 600 });
  }

  /* ---------- rendering ---------- */
  function bubble(role, html, extra = '') {
    const div = document.createElement('div');
    div.className = `msg ${role} ${extra}`.trim();
    if (typeof html === 'string') div.innerHTML = html; else div.appendChild(html);     // a string is our own markup (already escaped); a node is a formatted answer
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    return div;
  }
  function renderSuggestions() {
    sugg.hidden = history.length > 0;
    sugg.innerHTML = SUGGESTIONS.map((k) => `<button type="button" class="chip" data-q="${esc(t(k))}">${esc(t(k))}</button>`).join('');
  }
  function render() {                              // after a language change
    renderSuggestions();
    if (!history.length) { log.innerHTML = ''; bubble('assistant', `<p>${esc(t('chat.hello'))}</p>`, 'intro'); }
  }

  /* ---------- talking to the agent ---------- */
  async function send(text) {
    text = text.trim().slice(0, MAX_LEN);
    if (!text || busy) return;
    busy = true; form.querySelector('button').disabled = true;
    log.querySelector('.intro')?.remove();
    bubble('user', `<p>${esc(text)}</p>`);
    const past = history.slice(-6);
    history.push({ role: 'user', content: text });
    renderSuggestions();
    const AGENT_URL = agentUrl();
    if (!AGENT_URL) {                              // this build has no agent address
      bubble('assistant', `<p>${esc(t('chat.offline'))}</p>`, 'error');
      history.pop(); busy = false; form.querySelector('button').disabled = false;
      return;
    }
    const wait = bubble('assistant', `<p>${esc(t('chat.thinking'))}</p>`, 'thinking');
    try {
      const r = await fetch(`${AGENT_URL}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...byoHeaders() },   // the visitor's own key, if set in Settings
        body: JSON.stringify({ message: text, history: past, lang: getLang() })
      });
      const body = await r.json().catch(() => ({}));
      wait.remove();
      if (!r.ok) {
        bubble('assistant', `<p>${esc(typeof body.detail === 'string' ? body.detail : t('chat.error'))}</p>`, 'error');
        history.pop();
        return;
      }
      history.push({ role: 'assistant', content: body.answer });
      bubble('assistant', format(String(body.answer ?? '')));
      highlight(body.highlights);
    } catch {
      wait.remove();
      bubble('assistant', `<p>${esc(t('chat.error'))}</p>`, 'error');
      history.pop();
    } finally {
      busy = false; form.querySelector('button').disabled = false;
      input.focus({ preventScroll: true });
    }
  }

  /* ---------- open / close ---------- */
  function open() {
    panel.hidden = false; btn.setAttribute('aria-pressed', 'true');
    document.body.classList.add('chat-open');
    if (!log.children.length) render();
    input.focus({ preventScroll: true });
  }
  function close() {
    if (panel.hidden) return;
    panel.hidden = true; btn.setAttribute('aria-pressed', 'false');
    document.body.classList.remove('chat-open');
    if (map.getSource('agent-hl')) map.getSource('agent-hl').setData(empty);
    btn.focus({ preventScroll: true });
  }

  btn.onclick = () => (panel.hidden ? open() : close());
  $('chat-close').onclick = close;
  form.addEventListener('submit', (e) => { e.preventDefault(); const v = input.value; input.value = ''; send(v); });
  sugg.addEventListener('click', (e) => { const b = e.target.closest('[data-q]'); if (b) send(b.dataset.q); });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  function setEnabled(on) { btn.hidden = !on; if (!on) close(); }

  return { render, close, setEnabled, restyle: styleRing };
}
