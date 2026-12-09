// Guided tour: one real element at a time is lit (the rest is dimmed), with a small card next to it.
// Also offers the tour once on the first visit. The card and the dim layer are built here; the offer dialog is in index.html.

import { ART } from './tour-art.js';

const PAD = 6;            // space between the lit element and its ring
const GAP = 12;           // space between the ring and the card
const EDGE = 12;          // the card never gets closer than this to the screen edge

// A step has: id (text keys tour.<id>.t / tour.<id>.d), a target and optionally a body() that builds the text.
// target: a CSS selector, a list of selectors (the ring wraps all of them), or null (centred card, whole screen dimmed).
// clear: true = no dimming, so the map stays readable (used for the circles step, which has no single element to light).
const STEPS = [
  { id: 'welcome', target: null },
  { id: 'report',  target: '#btn-report' },
  { id: 'search',  target: '#search' },
  { id: 'topic',   target: '#topic' },
  { id: 'legend',  target: '#legend', body: (t) => legendText(t) },
  { id: 'circles', target: null, clear: true },
  { id: '3d',      target: '#btn-3d' },
  { id: 'layers',  target: '#btn-layers' },
  { id: 'tm',      target: '#btn-tm' },                   // skipped while the button is hidden (no time-machine SQL): usable() finds no visible target
  { id: 'ctrl',    target: ['.ctrl-locate', '.maplibregl-ctrl-zoom-in', '.compass-group'], group: true, body: (t) => t(window.matchMedia('(max-width: 700px)').matches ? 'tour.ctrl.d.phone' : 'tour.ctrl.d') },
  { id: 'lang',    target: '#lang' },
  { id: 'chat',    target: '#btn-chat' },
  { id: 'settings', target: '#btn-settings', body: (t) => (window.matchMedia('(max-width: 700px)').matches ? t('tour.settings.d.phone') : t('tour.settings.d')) },
  { id: 'info',    target: '#btn-info' },
  { id: 'help',    target: '#btn-tour' }
];

// the legend words change with the topic: read them from the legend itself
function legendText(t) {
  const topic = document.body.dataset.topic;
  if (topic === 'all') return t('tour.legend.all') + '\n' + t('tour.legend.tap');
  if (topic === 'obstacle') return t('tour.legend.obs') + '\n' + t('tour.legend.tap');
  const txt = (id) => (document.getElementById(id)?.textContent || '').trim();
  return t('tour.legend.dots', { bad: txt('lg-bad'), warn: txt('lg-warn'), good: txt('lg-good') }) + '\n' + t('tour.legend.count') + '\n' + t('tour.legend.tap');
}

const shown = (el) => {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
};

export function initTour({ $, t, store, openDialog, closeDialog, prepare }) {
  const offerEl = $('tour-offer'), helpBtn = $('btn-tour');
  let root = null, ring, card, elArt, artKey = '', elStep, elTitle, elText, btnBack, btnNext, btnX;
  let steps = [], index = 0, opened = false, returnTo = null, lastKey = '', timer = 0;

  /* ---------- elements ---------- */
  function build() {
    root = document.createElement('div');
    root.id = 'tour'; root.hidden = true;
    root.innerHTML =
      '<div class="tour-shield"></div>' +
      '<div class="tour-ring"></div>' +
      '<div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title" tabindex="-1">' +
        '<div class="tour-art"></div>' +
        '<button type="button" class="tour-x"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button>' +
        '<p class="tour-step"></p>' +
        '<h2 id="tour-title"></h2>' +
        '<p class="tour-text" aria-live="polite"></p>' +
        '<div class="tour-actions"><button type="button" class="btn soft tour-back"></button><button type="button" class="btn primary tour-next"></button></div>' +
      '</div>';
    document.body.appendChild(root);
    ring = root.querySelector('.tour-ring'); card = root.querySelector('.tour-card');
    elArt = root.querySelector('.tour-art'); elStep = root.querySelector('.tour-step'); elTitle = root.querySelector('h2'); elText = root.querySelector('.tour-text');
    btnBack = root.querySelector('.tour-back'); btnNext = root.querySelector('.tour-next'); btnX = root.querySelector('.tour-x');
    btnX.onclick = () => close();
    btnBack.onclick = () => go(index - 1);
    btnNext.onclick = () => (index >= steps.length - 1 ? finish() : go(index + 1));
    root.querySelector('.tour-shield').onclick = (e) => e.stopPropagation();   // tapping the dim area does nothing
  }

  /* ---------- geometry ---------- */
  function targetRect(step) {
    if (!step.target) return null;
    const list = Array.isArray(step.target) ? step.target : [step.target];
    const els = list.map((s) => {
      const el = document.querySelector(s);
      return step.group && el && !el.classList.contains('compass-group') ? el.closest('.maplibregl-ctrl-group') || el : el;   // the zoom buttons sit in a group
    }).filter(shown);
    if (!els.length) return null;
    const rs = els.map((e) => e.getBoundingClientRect());
    const left = Math.min(...rs.map((r) => r.left)), top = Math.min(...rs.map((r) => r.top));
    const right = Math.max(...rs.map((r) => r.right)), bottom = Math.max(...rs.map((r) => r.bottom));
    let radius = 16;
    if (els.length === 1) radius = parseFloat(getComputedStyle(els[0]).borderTopLeftRadius) || 16;
    return { left, top, right, bottom, width: right - left, height: bottom - top, radius };
  }
  const usable = (step) => !step.target || Boolean(targetRect(step));

  function place() {
    if (!opened) return;
    const step = steps[index], vw = window.innerWidth, vh = window.innerHeight;
    const r = targetRect(step);
    root.classList.toggle('clear', Boolean(step.clear));
    if (r) {
      const rr = { left: r.left - PAD, top: r.top - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 };
      Object.assign(ring.style, { left: rr.left + 'px', top: rr.top + 'px', width: rr.width + 'px', height: rr.height + 'px',
        borderRadius: Math.min(r.radius + PAD, rr.width / 2, rr.height / 2) + 'px' });
    } else {                                                    // no target: a point in the middle, its shadow dims everything
      Object.assign(ring.style, { left: vw / 2 + 'px', top: vh / 2 + 'px', width: '0px', height: '0px', borderRadius: '0px' });
    }
    // the card: same width rule as the app's dialogs, fully on screen
    let w = Math.min(380, vw - EDGE * 2);
    card.style.width = w + 'px';
    card.classList.remove('no-art');
    let h = card.offsetHeight;
    const safeTop = EDGE, safeBottom = vh - EDGE;
    if (elArt.firstChild && (r ? h > Math.max(r.top - PAD - GAP - safeTop, safeBottom - (r.bottom + PAD + GAP)) : h > safeBottom - safeTop)) {
      card.classList.add('no-art'); h = card.offsetHeight;      // too tall next to the target (landscape): drop the picture
    }
    let left, top;
    if (r) {
      const above = r.top - PAD - GAP - safeTop, below = safeBottom - (r.bottom + PAD + GAP);
      const toRight = vw - (r.right + PAD + GAP) - EDGE, toLeft = r.left - PAD - GAP - EDGE;
      if (h > above && h > below && Math.max(toRight, toLeft) >= 300) {     // no room above or below (landscape): beside the target
        w = Math.min(w, Math.max(toRight, toLeft)); card.style.width = w + 'px'; h = card.offsetHeight;
        left = toRight >= w ? r.right + PAD + GAP : r.left - PAD - GAP - w;
        top = (r.top + r.bottom) / 2 - h / 2;
      } else {
        const putBelow = below >= h || (above < h && below >= above);
        top = putBelow ? r.bottom + PAD + GAP : r.top - PAD - GAP - h;
        left = (r.left + r.right) / 2 - w / 2;
      }
    } else if (step.clear) {                                    // circles: keep the middle of the map free, card low, above the report button
      const dock = $('btn-report') && shown($('btn-report')) ? $('btn-report').getBoundingClientRect().top : vh - 80;
      top = dock - GAP - h;
      left = (vw - w) / 2;
    } else {
      top = (vh - h) / 2; left = (vw - w) / 2;
    }
    left = Math.max(EDGE, Math.min(left, vw - w - EDGE));
    top = Math.max(safeTop, Math.min(top, safeBottom - h));
    card.style.left = left + 'px'; card.style.top = top + 'px';
  }

  /* ---------- content ---------- */
  function render() {
    if (!opened) return;
    const step = steps[index], last = index === steps.length - 1;
    card.setAttribute('aria-label', t('tour.label'));
    btnX.setAttribute('aria-label', t('tour.close')); btnX.title = t('tour.close');
    const key = step.id + '|' + t('tour.back');                  // new picture only when the step or the language changes (keeps the loop running)
    if (key !== artKey) { artKey = key; elArt.innerHTML = ART[step.id] ? ART[step.id](t) : ''; }
    elStep.textContent = t('tour.step', { n: index + 1, total: steps.length });
    elTitle.textContent = t(`tour.${step.id}.t`);
    elText.textContent = step.body ? step.body(t) : t(`tour.${step.id}.d`);
    btnBack.textContent = t('tour.back'); btnBack.hidden = index === 0;
    btnNext.textContent = t(last ? 'tour.finish' : 'tour.next');
    if (!card.contains(document.activeElement)) card.focus({ preventScroll: true });
    place();
  }
  function go(i) {
    index = Math.max(0, Math.min(i, steps.length - 1));
    render();
  }

  /* ---------- open / close ---------- */
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const items = [...card.querySelectorAll('button')].filter((b) => !b.hidden && !b.disabled);
    const first = items[0], last = items[items.length - 1], cur = document.activeElement;
    if (!card.contains(cur)) { e.preventDefault(); first.focus(); return; }
    if (e.shiftKey && (cur === first || cur === card)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
  }
  const onResize = () => place();
  function watch() {                                            // the legend text and size can change under the card
    const key = [index, t('tour.next'), document.body.dataset.topic, $('count')?.textContent].join('|');
    if (key !== lastKey) { lastKey = key; render(); } else place();
  }

  function start() {
    if (opened) return;
    if (prepare && prepare() === false) return;
    if (!root) build();
    steps = STEPS.filter(usable);
    if (!steps.length) return;
    returnTo = document.activeElement;
    index = 0; opened = true; lastKey = '';
    root.hidden = false; document.body.classList.add('tour-open');
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);
    timer = setInterval(watch, 400);
    render();
    card.focus({ preventScroll: true });
  }
  function close() {
    if (!opened) return;
    opened = false; root.hidden = true; clearInterval(timer); document.body.classList.remove('tour-open');
    elArt.innerHTML = ''; artKey = '';                          // stops the animation
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('orientationchange', onResize);
    if (window.visualViewport) window.visualViewport.removeEventListener('resize', onResize);
    const back = returnTo && document.contains(returnTo) && returnTo.getClientRects().length ? returnTo : helpBtn;
    if (back) back.focus({ preventScroll: true });
    returnTo = null;
  }
  function finish() { store.set('tour', 'done'); close(); }

  /* ---------- the one-time offer ---------- */
  const anyDialogOpen = () => [...document.querySelectorAll('.modal')].some((m) => !m.hidden && m !== offerEl);
  function offer() {
    if (store.get('tour') || opened || anyDialogOpen()) return;
    store.set('tour', 'offered');
    document.addEventListener('keydown', onOfferKey, true);
    openDialog(offerEl);
    offerEl.querySelector('h2').focus({ preventScroll: true });
  }
  function closeOffer() { document.removeEventListener('keydown', onOfferKey, true); closeDialog(offerEl, helpBtn); }
  function onOfferKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeOffer(); return; }
    if (e.key !== 'Tab') return;
    const items = [...offerEl.querySelectorAll('button')], first = items[0], last = items[items.length - 1], cur = document.activeElement;
    if (e.shiftKey && (cur === first || !items.includes(cur))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (cur === last || !items.includes(cur))) { e.preventDefault(); first.focus(); }
  }
  $('to-later').onclick = closeOffer;
  $('to-go').onclick = () => { closeOffer(); start(); };
  helpBtn.onclick = () => start();

  return { start, offer, render, close, isOpen: () => opened };
}
