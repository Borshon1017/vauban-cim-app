// Face and people icons for the report circles. Drawn once with canvas (flat, Apple-style), used by the map symbol
// layers (map.addImage) and, as small data URLs, by the legend. Colours: the same hues as the old plain circles.
export const FILL = { bad: '#ff453a', warn: '#ffd60a', good: '#30d158' };
const DARK = { bad: '#3a0d0d', warn: '#3a2a00', good: '#0c2a14' };   // the face / people colour: a darker shade of the circle
export const ICON_BOX = 68, ICON_DIAM = 60;                          // logical px: image size, and the circle with its white border
export const BADGE_BOX = 30;
export const CLASSES = ['bad', 'warn', 'good'];
export const KINDS = ['safety', 'crowd'];

const ctx2d = (w, h, s) => { const c = document.createElement('canvas'); c.width = Math.round(w * s); c.height = Math.round(h * s); const g = c.getContext('2d'); g.scale(s, s); return [c, g]; };

function person(g, cx, cy, k, dark, edge) {
  g.beginPath(); g.moveTo(cx - 9.5 * k, cy + 14 * k);
  g.bezierCurveTo(cx - 9.5 * k, cy + 1 * k, cx - 5.5 * k, cy - 1.5 * k, cx, cy - 1.5 * k);
  g.bezierCurveTo(cx + 5.5 * k, cy - 1.5 * k, cx + 9.5 * k, cy + 1 * k, cx + 9.5 * k, cy + 14 * k); g.closePath();
  g.moveTo(cx + 5.4 * k, cy - 8.5 * k); g.arc(cx, cy - 8.5 * k, 5.4 * k, 0, Math.PI * 2);          // head (same path: one fill, one outline)
  g.lineWidth = 4.2; g.strokeStyle = edge; g.lineJoin = 'round'; g.stroke(); g.fillStyle = dark; g.fill('nonzero');
}

// kind 'safety' | 'crowd', cls 'bad' | 'warn' | 'good'; s = canvas scale. Returns a canvas.
export function drawIcon(kind, cls, s) {
  const [c, g] = ctx2d(ICON_BOX, ICON_BOX, s), m = ICON_BOX / 2, R = ICON_DIAM / 2, dark = DARK[cls], fill = FILL[cls];
  g.save(); g.shadowColor = 'rgba(0,0,0,.32)'; g.shadowBlur = 5; g.shadowOffsetY = 1.8;
  g.beginPath(); g.arc(m, m, R, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill(); g.restore();
  g.beginPath(); g.arc(m, m, R - 3.2, 0, Math.PI * 2); g.fillStyle = fill; g.fill();
  g.lineCap = 'round'; g.lineWidth = 6.4; g.strokeStyle = dark; g.fillStyle = dark;
  if (kind === 'safety') {
    for (const dx of [-10.5, 10.5]) { g.beginPath(); g.arc(m + dx, m - 12, 5.2, 0, Math.PI * 2); g.fill(); }
    g.beginPath();
    if (cls === 'good') { g.moveTo(m - 13, m + 1); g.quadraticCurveTo(m, m + 17, m + 13, m + 1); }
    else if (cls === 'warn') { g.moveTo(m - 11, m + 6); g.lineTo(m + 11, m + 6); }
    else { g.moveTo(m - 12, m + 11); g.quadraticCurveTo(m, m - 3, m + 12, m + 11); }
    g.stroke();
  } else {
    g.save(); g.beginPath(); g.arc(m, m, R - 3.2, 0, Math.PI * 2); g.clip();
    if (cls === 'good') person(g, m, m + 1, 1.8, dark, fill);
    else if (cls === 'warn') { person(g, m - 11, m + 3, 1.4, dark, fill); person(g, m + 11, m + 3, 1.4, dark, fill); }
    else { person(g, m - 17, m + 6, 1.05, dark, fill); person(g, m + 17, m + 6, 1.05, dark, fill); person(g, m, m + 1, 1.35, dark, fill); }
    g.restore();
  }
  return c;
}
const BADGE = { bad: '#b3181a', warn: '#8a6200', good: '#0b6a2e' };   // a notch deeper than the circle so the white number stays readable
export function drawBadge(cls, s) {
  const [c, g] = ctx2d(BADGE_BOX, BADGE_BOX, s), m = BADGE_BOX / 2;
  g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 3; g.shadowOffsetY = 1;
  g.beginPath(); g.arc(m, m, 12.5, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
  g.shadowColor = 'transparent';
  g.beginPath(); g.arc(m, m, 10.3, 0, Math.PI * 2); g.fillStyle = BADGE[cls]; g.fill();
  return c;
}
export const iconName = (kind, cls) => `rp-${kind}-${cls}`;
export const badgeName = (cls) => `rpb-${cls}`;
export const parseName = (id) => { const m = /^rp-(safety|crowd)-(bad|warn|good)$/.exec(id); if (m) return { icon: [m[1], m[2]] }; const b = /^rpb-(bad|warn|good)$/.exec(id); return b ? { badge: b[1] } : null; };
const imgData = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height);
// add one image to the map (safe to call again)
export function addMapImage(map, id, ratio) {
  const p = parseName(id); if (!p || map.hasImage(id)) return;
  const c = p.icon ? drawIcon(p.icon[0], p.icon[1], ratio) : drawBadge(p.badge, ratio);
  map.addImage(id, imgData(c), { pixelRatio: ratio });
}
export function addAllMapImages(map, ratio) {
  for (const k of KINDS) for (const cl of CLASSES) addMapImage(map, iconName(k, cl), ratio);
  for (const cl of CLASSES) addMapImage(map, badgeName(cl), ratio);
}
const urls = {};
export function iconURL(kind, cls) { const k = kind + cls; return urls[k] || (urls[k] = drawIcon(kind, cls, 2).toDataURL()); }

// Sizes of the icons on the map, shared with the chat highlight ring so that it follows the same rules.
export const ALL_SHIFT = 21, ALL_SCALE = 0.75;      // "All" topic: pixels each icon moves away from the square centre, and its size factor
export const DIAM = [[3, 40], [15, 52], [60, 72]];  // icon diameter in pixels at zoom 16 for 3 / 15 / 60 reports
export const ZOOM_K = [[13, 0.42], [14, 0.6], [16, 1]];   // smaller icons when zoomed out, so they pile up less
// an expression over reports (and zoom) built from a function of the diameter in pixels
export function hotScaled(k, fn, arr) {
  const per = (z) => ['interpolate', ['linear'], ['get', 'reports'], ...DIAM.flatMap(([n, d]) => [n, arr ? ['literal', fn(d * k * z)] : fn(d * k * z)])];
  return ['interpolate', ['linear'], ['zoom'], ...ZOOM_K.flatMap(([zz, z]) => [zz, per(z)])];
}
