// "Time machine": a round button opens a small panel with a day (native date picker) and a two-handle slider for the time of
// that day (00:00 to 24:00, 30-minute steps), plus the Paris-time date helpers used by the map pop-up. Days are 'YYYY-MM-DD'
// strings in Paris time. While the panel is closed the window is the whole period (first report to now): the map shows everything.
// While it is open the window is the chosen day and hours (for today, the end never goes past now).

const TZ = 'Europe/Paris';
const DAY = 86400000;

const partsFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const parts = (ms) => Object.fromEntries(partsFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));

export const parisToday = () => { const p = parts(Date.now()); return `${p.year}-${p.month}-${p.day}`; };
export const addDays = (ymd, n) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
export const diffDays = (a, b) => { const f = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); }; return Math.round((f(b) - f(a)) / DAY); };
export const validDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) && !isNaN(Date.parse(s.slice(0, 10)));

// UTC milliseconds of 00:00 (or of that many minutes later, on the wall clock) in Paris on that day (two corrections handle summer and winter time)
export function parisDayStartMs(ymd, minutes = 0) {
  const [y, m, d] = ymd.split('-').map(Number), want = Date.UTC(y, m - 1, d, 0, minutes);
  let guess = want;
  for (let i = 0; i < 2; i++) {
    const p = parts(guess);
    guess += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  }
  return guess;
}
export const windowFor = (from, to) => ({
  p_from: new Date(parisDayStartMs(from)).toISOString(),
  p_to: new Date(parisDayStartMs(addDays(to, 1)) - 1).toISOString()          // last millisecond of the last day
});

// "09/12/2026" and "13h47" (FR) or "13:47" (EN), in Paris time, from an ISO timestamp
export function fmtDate(iso) { const p = parts(Date.parse(iso)); return `${p.day}/${p.month}/${p.year}`; }
export function fmtTime(iso, lang) { const p = parts(Date.parse(iso)); return lang === 'fr' ? `${p.hour}h${p.minute}` : `${p.hour}:${p.minute}`; }

function shortDay(ymd, lang, today) {
  const [y, m, d] = ymd.split('-').map(Number);
  const o = { timeZone: 'UTC', day: 'numeric', month: 'short' };
  if (ymd.slice(0, 4) !== today.slice(0, 4)) o.year = 'numeric';
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', o).format(new Date(Date.UTC(y, m - 1, d, 12)));
}

const STEP = 30, DAY_MIN = 1440, N = DAY_MIN / STEP;
const hhmm = (i) => { const m = i * STEP; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

export function initTimeMachine({ $, t, getLang, onChange, onToggle }) {
  const box = $('tm'), btn = $('btn-tm'), lo = $('tm-lo'), hi = $('tm-hi'), fill = $('tm-fill'), label = $('tm-label');
  const dateBtn = $('tm-date'), dateTxt = $('tm-date-t'), dayIn = $('tm-day'), closeBtn = $('tm-close');
  const st = { available: false, open: false, min: null, today: null, day: null, a: 0, b: N };
  let timer = null;

  const allDay = () => st.a === 0 && st.b === N;
  const dayText = () => {
    if (st.day === st.today) return t('tm.today.cap');
    const [y, m, d] = st.day.split('-'); return `${d}/${m}/${y}`;
  };
  const rangeText = () => (allDay() ? t('tm.allday') : `${hhmm(st.a)} → ${hhmm(st.b)}`);
  // the window for the database
  function win() {
    if (!st.open) return windowFor(st.min, st.today);                           // closed: everything, as the map always did
    const from = parisDayStartMs(st.day, st.a * STEP);
    let to = st.b === N ? parisDayStartMs(addDays(st.day, 1)) - 1 : parisDayStartMs(st.day, st.b * STEP);
    if (st.day === st.today) to = Math.min(to, Date.now());
    return { p_from: new Date(from).toISOString(), p_to: new Date(Math.max(from, to)).toISOString() };
  }
  function render() {
    btn.hidden = !st.available;
    btn.setAttribute('aria-expanded', String(st.open && st.available));
    btn.setAttribute('aria-pressed', String(st.open && st.available));
    box.hidden = !st.available || !st.open;
    const name = t('tm.label');
    btn.title = name; btn.setAttribute('aria-label', name); box.setAttribute('aria-label', name);
    closeBtn.setAttribute('aria-label', t('tm.close')); closeBtn.title = t('tm.close');
    if (!st.available) return;
    dayIn.min = st.min; dayIn.max = st.today; dayIn.value = st.day;
    dayIn.setAttribute('aria-label', t('tm.day'));
    dateTxt.textContent = dayText();
    lo.value = String(st.a); hi.value = String(st.b);
    fill.style.left = (st.a / N * 100) + '%'; fill.style.width = ((st.b - st.a) / N * 100) + '%';
    label.textContent = rangeText();
    lo.setAttribute('aria-label', t('tm.from')); hi.setAttribute('aria-label', t('tm.to'));
    lo.setAttribute('aria-valuetext', hhmm(+lo.value)); hi.setAttribute('aria-valuetext', hhmm(+hi.value));
    lo.style.zIndex = st.a > N / 2 ? '3' : '1'; hi.style.zIndex = '2';          // when both handles meet, the one that can still move is on top
  }
  const fire = () => { clearTimeout(timer); timer = setTimeout(() => onChange(win()), 250); };
  function setOpen(on) {
    on = Boolean(on) && st.available;
    if (on === st.open) return;
    st.open = on;
    if (on) { st.day = st.today; st.a = 0; st.b = N; }                             // each opening starts on today, the whole day
    render(); fire();
    if (onToggle) onToggle(on);
  }

  btn.addEventListener('click', () => setOpen(!st.open));
  closeBtn.addEventListener('click', () => { setOpen(false); btn.focus({ preventScroll: true }); });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btn.focus({ preventScroll: true }); } });
  lo.addEventListener('input', () => { let i = +lo.value; if (i > st.b) { i = st.b; lo.value = String(i); } st.a = i; render(); fire(); });
  hi.addEventListener('input', () => { let j = +hi.value; if (j < st.a) { j = st.a; hi.value = String(j); } st.b = j; render(); fire(); });
  const pickDay = () => {
    const v = dayIn.value;
    if (!validDay(v)) return;
    st.day = v < st.min ? st.min : v > st.today ? st.today : v;
    render(); fire();
  };
  dayIn.addEventListener('change', pickDay);
  dayIn.addEventListener('input', pickDay);
  // the date input covers the whole button (invisible), so a tap opens the native picker everywhere; showPicker() makes a desktop click do the same
  dateBtn.addEventListener('click', () => { try { if (dayIn.showPicker) dayIn.showPicker(); } catch { /* the visible input handles it */ } });
  return {
    // min: first day with a report; today: today in Paris. Shows the button.
    setRange(min, today) {
      const wasToday = st.day === null || st.day === st.today;
      st.min = min > today ? today : min; st.today = today; st.available = true;
      if (wasToday || st.day > today) st.day = today;
      if (st.day < st.min) st.day = st.min;
      render();
    },
    disable() { st.available = false; st.open = false; render(); },
    get available() { return st.available; },
    get open() { return st.open; },
    close() { if (st.open) setOpen(false); },
    box, btn,
    // window for the database, or null while the feature is not available
    window() { return st.available ? win() : null; },
    // the vote buttons show when the window runs to now or later: panel closed, or today until the end of the day
    atToday() { return st.available && (!st.open || (st.day === st.today && st.b === N)); },
    render
  };
}
