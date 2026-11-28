// Vauban digital-twin layers: the QGIS data (public/data/*.geojson, built by `npm run data`).
// Flat 2D by default. The 3D view (Settings) uses the team's design rules:
//   buildings extruded by `hauteur`, trees by maximum canopy height, slender "lollipop" street lamps from `Hauteurs`,
//   and clean single-line pedestrian crossings that only appear when zoomed in to street level.
const ATTRIBUTION = 'Vauban dataset: IGN BD TOPO · OpenStreetMap contributors · MEL';
const BEFORE = 'outside-mask';                       // our layers sit under the mask, the report circles sit above it

export const LAYER_KEYS = ['buildings', 'trees', 'lamps', 'signals', 'benches', 'crossings', 'parking', 'bus', 'basepoi'];
export const LAYER_DEFAULTS = { buildings: true, trees: true, lamps: true, signals: true, benches: true, crossings: true, parking: true, bus: true, basepoi: true };

// ---- small shapes made in the browser (a pole is a thin circle, a lamp head is a wider one on top)
function disc(lng, lat, r, n = 10) {
  const dLat = r / 111320, dLng = r / (111320 * Math.cos((lat * Math.PI) / 180)), ring = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * 2 * Math.PI; ring.push([lng + Math.cos(a) * dLng, lat + Math.sin(a) * dLat]); }
  ring.push(ring[0]); return [ring];
}
function box(lng, lat, w, d) {
  const dLat = d / 2 / 111320, dLng = w / 2 / (111320 * Math.cos((lat * Math.PI) / 180));
  return [[[lng - dLng, lat - dLat], [lng + dLng, lat - dLat], [lng + dLng, lat + dLat], [lng - dLng, lat + dLat], [lng - dLng, lat - dLat]]];
}
const shape = (coords, base, top, extra) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: coords }, properties: { b: base, t: top, ...extra } });
const FC = (features) => ({ type: 'FeatureCollection', features });

export const TUNING = {                              // sizes in metres: change here to restyle the 3D view
  lampPole: 0.12, lampHead: 0.38, lampHeadHeight: 0.45,
  signalPole: 0.1, signalHead: 0.3, signalHeadHeight: 0.9,
  trunk: 0.22,
  crownScale: 0.5, crownMaxR: 6,                     // the measured crowns are very wide (median 7.6 m radius, some 80 m): draw them at 50 %, never wider than 6 m, so streets stay readable
  lampArm: 0.9, benchLength: 1.5,
  benchScale: 1.8                                    // benches are drawn 1.8x their real size so they read well on the map
};

// dev-only build stats (polygons + ms per generated 3D source), read as window.__vbuild
const timed = (name, fn) => {
  const t0 = performance.now(), fc = fn();
  try { if (import.meta.env && import.meta.env.DEV) (window.__vbuild = window.__vbuild || {})[name] = { polys: fc.features.length, ms: +(performance.now() - t0).toFixed(1) }; } catch { /* stats are optional */ }
  return fc;
};

const PALETTE_SIZE = 8;                             // colours per tree palette (see C.trees)

// the crown polygons in the data are the full measured canopy (often 15-30 m wide). Drawn like that they cover whole streets,
// so each one is shrunk towards its own centre (cx, cy): scaled by crownScale and capped at crownMaxR metres of radius
function shrinkCrowns(fc) {
  if (!fc) return fc;
  const M = 111320;
  return FC(fc.features.map((f) => {
    if (f.geometry.type !== 'Polygon') return f;
    const { cx, cy } = f.properties, k = Math.cos((cy * Math.PI) / 180);
    const ring = f.geometry.coordinates[0];
    const r = Math.max(...ring.map(([x, y]) => Math.hypot((x - cx) * M * k, (y - cy) * M)));
    const m = r > 0 ? Math.min(TUNING.crownScale, TUNING.crownMaxR / r) : 1;
    const ci = Math.abs(Math.imul(Math.round(cx * 1e6), 73856093) ^ Math.imul(Math.round(cy * 1e6), 19349663)) % PALETTE_SIZE;   // fixed colour per tree
    return { ...f, properties: { ...f.properties, ci }, geometry: { type: 'Polygon', coordinates: [ring.map(([x, y]) => [cx + (x - cx) * m, cy + (y - cy) * m])] } };
  }));
}

// ---- street-furniture models: small low-poly pieces built from boxes and discs (floating parts use base > 0).
// Everything of one kind goes in ONE source, and a part kind `c` picks the colour, so each kind stays a single layer.
const MLAT = 111320;
const mlng = (lat) => MLAT * Math.cos((lat * Math.PI) / 180);
// rectangle w (along angle `ang`) x d (across), centred at (lng, lat) + (ox, oy) metres east/north
function quad(lng, lat, ox, oy, w, d, ang = 0) {
  const k = mlng(lat), c = Math.cos(ang), s = Math.sin(ang), ring = [];
  for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]]) {
    const a = (u * w) / 2, b = (v * d) / 2;
    ring.push([lng + (ox + a * c - b * s) / k, lat + (oy + a * s + b * c) / MLAT]);
  }
  return [ring];
}
const hash = (x, y) => Math.abs(Math.imul(Math.round(x * 1e6), 73856093) ^ Math.imul(Math.round(y * 1e6), 19349663));
const mix = (a, b, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.substr(i, 2), 16) * (1 - t) + parseInt(b.substr(i, 2), 16) * t).toString(16).padStart(2, '0')).join('');

// "which way does the street run here": the nearest building facade gives an angle (street furniture stands along facades)
// and a unit vector pointing from the facade towards the street. Edges are put in a coarse grid once, so each query is cheap.
function facadeFinder(buildings) {
  if (!buildings) return () => null;
  const CELL = 0.0004, grid = new Map(), key = (i, j) => i * 100003 + j;
  const addEdge = (a, b) => {
    const i0 = Math.floor(Math.min(a[0], b[0]) / CELL), i1 = Math.floor(Math.max(a[0], b[0]) / CELL), j0 = Math.floor(Math.min(a[1], b[1]) / CELL), j1 = Math.floor(Math.max(a[1], b[1]) / CELL);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = key(i, j); (grid.get(k) || grid.set(k, []).get(k)).push([a, b]); }
  };
  for (const f of buildings.features) {
    const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const poly of polys) for (const ring of poly) for (let i = 0; i < ring.length - 1; i++) addEdge(ring[i], ring[i + 1]);
  }
  return (lng, lat) => {
    const k = mlng(lat), i0 = Math.floor(lng / CELL), j0 = Math.floor(lat / CELL);
    let best = null, bd = 25;
    for (let i = i0 - 1; i <= i0 + 1; i++) for (let j = j0 - 1; j <= j0 + 1; j++) for (const [a, b] of grid.get(key(i, j)) || []) {
      const ax = (a[0] - lng) * k, ay = (a[1] - lat) * MLAT, ex = (b[0] - a[0]) * k, ey = (b[1] - a[1]) * MLAT, L2 = ex * ex + ey * ey;
      if (L2 < 0.01) continue;
      const t = Math.max(0, Math.min(1, -(ax * ex + ay * ey) / L2)), px = -(ax + ex * t), py = -(ay + ey * t), d = Math.hypot(px, py);   // p = from the facade point to our point
      if (d < bd && d > 0.01) { bd = d; best = { ang: Math.atan2(ey, ex), nx: px / d, ny: py / d }; }
    }
    return best;
  };
}
// orientation of one object: along the facade if one is near, otherwise a fixed pseudo-random angle
function orient(find, lng, lat) {
  const o = find(lng, lat);
  if (o) return o;
  const a = (hash(lng, lat) % 360) * (Math.PI / 180);
  return { ang: a, nx: -Math.sin(a), ny: Math.cos(a) };
}

function lamps3d(fc, find) {
  const out = [];
  for (const f of fc.features) {
    const [x, y] = f.geometry.coordinates, h = f.properties.h || 3, { nx, ny } = orient(find, x, y), a = Math.atan2(ny, nx), L = TUNING.lampArm;
    out.push(shape(disc(x, y, 0.24, 8), 0, 0.3, { c: 'plinth' }));                                              // base plinth
    out.push(shape(disc(x, y, TUNING.lampPole, 6), 0.3, h, { c: 'pole' }));                                     // slim pole
    out.push(shape(quad(x, y, nx * L / 2, ny * L / 2, L + 0.12, 0.1, a), h - 0.2, h - 0.08, { c: 'pole' }));  // arm towards the street (floating)
    out.push(shape(quad(x, y, nx * L, ny * L, 0.6, 0.3, a), h - 0.4, h - 0.2, { c: 'lamp' }));                  // warm lamp head hanging at the end
  }
  return FC(out);
}
function signals3d(fc, find) {
  const out = [], hd = TUNING.signalHeadHeight;
  for (const f of fc.features) {
    const [x, y] = f.geometry.coordinates, h = f.properties.h || 3.5, { ang, nx, ny } = orient(find, x, y), ex = Math.cos(ang), ey = Math.sin(ang);
    const hx = nx * 0.2, hy = ny * 0.2, b = h - hd;                                                            // the head sits a little towards the street
    out.push(shape(disc(x, y, 0.2, 6), 0, 0.25, { c: 'plinth' }));
    out.push(shape(disc(x, y, TUNING.signalPole, 6), 0.25, h, { c: 'pole' }));
    out.push(shape(quad(x, y, hx / 2, hy / 2, 0.2, 0.1, Math.atan2(ny, nx)), h - 0.3, h - 0.18, { c: 'pole' })); // short bracket
    out.push(shape(quad(x, y, hx, hy, 0.3, 0.26, Math.atan2(ny, nx)), b, h, { c: 'signal' }));                  // dark housing
    for (const side of [1, -1]) [['red', 0.72], ['amber', 0.46], ['green', 0.2]].forEach(([c, z]) =>              // 3 lights on each face (traffic comes both ways)
      out.push(shape(quad(x, y, hx + ex * side * 0.15, hy + ey * side * 0.15, 0.16, 0.07, ang + Math.PI / 2), b + z - 0.09, b + z + 0.09, { c })));
  }
  return FC(out);
}
function benches3d(fc, find) {
  const out = [], K = TUNING.benchScale, W = TUNING.benchLength * K;
  for (const f of fc.features) {
    const [x, y] = f.geometry.coordinates, { ang, nx, ny } = orient(find, x, y), ex = Math.cos(ang), ey = Math.sin(ang);
    out.push(shape(quad(x, y, 0, 0, W, 0.45 * K, ang), 0.4 * K, 0.47 * K, { c: 'seat' }));                                       // seat slab
    out.push(shape(quad(x, y, -nx * 0.2 * K, -ny * 0.2 * K, W, 0.06 * K, ang), 0.55 * K, 0.95 * K, { c: 'seat' }));             // backrest, on the facade side
    for (const s of [1, -1]) out.push(shape(quad(x, y, ex * s * (W / 2 - 0.15 * K), ey * s * (W / 2 - 0.15 * K), 0.07 * K, 0.45 * K, ang), 0, 0.4 * K, { c: 'leg' }));   // two dark legs
  }
  return FC(out);
}
// trunk: a small flared foot + a thin trunk up to the middle of the crown
function trunks3d(fc) {
  const out = [];
  for (const f of fc.features) {
    const { z, cx, cy } = f.properties;
    if (z <= 3) continue;
    out.push(shape(disc(cx, cy, TUNING.trunk * 1.5, 6), 0, 0.6, {}));
    out.push(shape(disc(cx, cy, TUNING.trunk, 6), 0.6, z * 0.55, {}));
  }
  return FC(out);
}
// crown: 3 stacked tiers cut from the same crown polygon scaled about its centre: a wide skirt, a full middle and a small cap.
// Short trees are round (cap and skirt wide), tall ones conical (steps get narrower toward the top). `cc` = colour index * 3 + tier.
function crowns3d(fc) {
  const out = [];
  for (const f of fc.features) {
    if (f.geometry.type !== 'Polygon') continue;
    const { z, cx, cy, ci } = f.properties, ring = f.geometry.coordinates[0], w = Math.max(0, Math.min(1, (z - 10) / 10));
    const L = (a, b) => a + (b - a) * w;                                       // round (w = 0) to conical (w = 1)
    const half = ring.filter((_, i) => i % 2 === 0 || i === ring.length - 1);  // fewer corners for the small cap
    const tiers = [[L(0.42, 0.4), L(0.62, 0.6), L(0.8, 1), ring], [L(0.55, 0.55), L(0.86, 0.82), L(1, 0.76), ring], [L(0.78, 0.75), 1, L(0.5, 0.42), half]];
    tiers.forEach(([b, t, sc, r], k) => out.push(shape([r.map(([x, y]) => [cx + (x - cx) * sc, cy + (y - cy) * sc])], z * b, z * t, { cc: ci * 3 + k })));
  }
  return FC(out);
}

// ---- map symbols: a rounded square (never a circle: circles are the report areas) with a pictogram inside
const ICONS = { lamps: ['💡', '#f2a900'], signals: ['🚦', '#d6382e'], benches: ['🪑', '#8a6f4d'], parking: ['♿', '#2d5bff'], bus: ['🚌', '#0d8585'] };
function badge(emoji, color) {
  const S = 64, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
  const r = 15, x = 4, y = 4, w = S - 8, h = S - 8;
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 4; g.shadowOffsetY = 1; g.fillStyle = '#ffffff'; g.fill();
  g.shadowColor = 'transparent'; g.lineWidth = 5; g.strokeStyle = color; g.stroke();
  g.font = '32px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = color;
  g.fillText(emoji, S / 2, S / 2 + 3);
  return g.getImageData(0, 0, S, S);
}

async function load(name) {
  try { const r = await fetch(`/data/${name}.geojson`); if (!r.ok) throw new Error(r.status); return await r.json(); }
  catch (e) { console.warn('layer not loaded:', name, e.message); return null; }
}

// a small transparent tile with a few scattered leaves (drawn at 2x, used as a fill-pattern)
function leafPattern(colors) {
  const S = 64, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
  [[14, 16, 0.5, 0], [44, 12, 2.3, 1], [30, 36, 4.1, 0], [10, 50, 1.3, 1], [52, 46, 3.2, 0], [34, 58, 5.4, 1]].forEach(([x, y, a, k]) => {
    g.save(); g.translate(x, y); g.rotate(a); g.fillStyle = colors[k];
    g.beginPath(); g.moveTo(-5, 0); g.quadraticCurveTo(0, -4.5, 5, 0); g.quadraticCurveTo(0, 4.5, -5, 0); g.fill();   // pointed leaf
    g.restore();
  });
  return g.getImageData(0, 0, S, S);
}

// Base-map roads keep growing with the zoom: from z16 their width follows real metres (doubles every zoom level),
// so they stay in proportion with our buildings and crossings. Below z16 the style is left as it is.
const ROAD_M = [[/rail|hatching|subtle|pier|path/, 0],   // 0 = left as it is (rail, pier, footpaths: their dashes would turn into big squares)
   [/motorway_link|_link/, 6], [/motorway/, 18], [/trunk_primary/, 14], [/secondary_tertiary|highway_major/, 11],
  [/minor|street/, 7], [/service_track/, 4.5]];   // width in metres by road class
function widenRoads(map, lat = 50.636) {
  const mpp = (z) => 78271.517 * Math.cos((lat * Math.PI) / 180) / 2 ** z;   // metres per pixel at zoom z
  for (const l of map.getStyle().layers) {
    if (l.type !== 'line' || !/^(road_|bridge_|tunnel_)/.test(l.id)) continue;   // liberty uses road_*
    const w = (ROAD_M.find(([re]) => re.test(l.id)) || [])[1], expr = l.paint && l.paint['line-width'];
    if (!w || !Array.isArray(expr) || expr[0] !== 'interpolate') continue;
    const m = l.id.endsWith('_casing') ? w + 1.6 : w;                          // the casing is a little wider than the road
    const keep = expr.slice(3).reduce((a, v, i, all) => (i % 2 === 0 && v < 16 ? a.concat([v, all[i + 1]]) : a), []);
    map.setPaintProperty(l.id, 'line-width', ['interpolate', ['exponential', 2], ['zoom'], ...keep, 16, m / mpp(16), 20, m / mpp(20)]);
  }
}

// ---- add everything to the map. Returns controls for the Settings screen.
// 3D buildings coloured by their use (BD TOPO "usage", field `u`). Soft colours so the report circles stay readable;
// the flat 2D map keeps its grey buildings. The map legend popover reads BLDG_USES and BLDG_OTHER.
export const BLDG_USES = [
  ['Résidentiel', '#f7d3b0'],               // housing: soft peach
  ['Commercial et services', '#b8d3f5'],    // shops and services: sky blue
  ['Industriel', '#d3c4f0'],                // industry: lilac
  ['Religieux', '#f3d68a'],                 // churches: butter gold
  ['Sportif', '#b4e6d6'],                   // sports: mint (not green, so it is not mistaken for a 'good' circle)
  ['Annexe', '#cfd5dd'],                    // sheds, garages: cool light grey
];
export const BLDG_OTHER = '#ece7df';               // "Indifférencié" (use not known): warm off-white
const BLDG_USE_COLOR = ['match', ['get', 'u'], ...BLDG_USES.flat(), BLDG_OTHER];

export async function addVaubanLayers(map) {
  const C = { bldg: '#d3dae2', bldgLine: '#aab5c2', bldg3d: '#dfe4ea', trees: ['#5fae6b', '#7bbf5a', '#a4c94f', '#c3d35a', '#3f8f58', '#8aa83c', '#d6d86a', '#4f9d63'], leaves: ['rgba(70,140,60,.42)', 'rgba(190,200,70,.5)'], casing: '#ffffff', mk1: '#111418', mk2: '#9aa3ad', red: '#d62828', yellow: '#f2b705', green: '#1e9e48', orange: '#f07b00', pole: '#4b5560' };
  widenRoads(map);
  const data = Object.fromEntries(await Promise.all(['buildings', 'trees', 'lamps', 'signals', 'benches', 'crossings', 'parking', 'bus'].map(async (n) => [n, await load(n)])));
  // a crossing is a MultiLineString of stripes: one line per stripe, numbered along the crossing, so the stripes can take turns in colour
  data.trees = shrinkCrowns(data.trees);
  if (data.crossings) data.crossings = FC(data.crossings.features.flatMap((f) => f.geometry.coordinates.map((c, i) => ({
    type: 'Feature', properties: { k: f.properties.k, i }, geometry: { type: 'LineString', coordinates: c } }))));
  const src = (id, d) => { if (d) map.addSource(id, { type: 'geojson', data: d, attribution: ATTRIBUTION }); return Boolean(d); };
  const add = (layer) => map.addLayer(layer, BEFORE);

  // the base style draws its own (relief) buildings: hide them, ours come from the BD TOPO data
  if (src('buildings', data.buildings)) {
    if (map.getLayer('building-3d')) map.setLayoutProperty('building-3d', 'visibility', 'none');   // the base map's own relief buildings never show: the 3D view is only for Vauban (outside stays flat)
    add({ id: 'bldg-flat', type: 'fill', source: 'buildings', paint: { 'fill-color': C.bldg, 'fill-outline-color': C.bldgLine } });
    add({ id: 'bldg-3d', type: 'fill-extrusion', source: 'buildings', layout: { visibility: 'none' },
      paint: { 'fill-extrusion-color': BLDG_USE_COLOR, 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-base': 0, 'fill-extrusion-opacity': 0.94, 'fill-extrusion-vertical-gradient': true } });
  }
  if (src('trees', data.trees)) {
    src('trunks', timed('trunks', () => trunks3d(data.trees)));
    src('trees3d', timed('crowns', () => crowns3d(data.trees)));
    // flat tree crowns go UNDER the base map's roads (the first tunnel_/road_/bridge_ layer), so a crown never hides a street, a name or a crossing
    const underRoads = (map.getStyle().layers.find((l) => /^(tunnel_|road_|bridge_)/.test(l.id)) || {}).id || BEFORE;
    const treeColor = ['match', ['get', 'ci'], ...C.trees.flatMap((c, i) => [i, c]), C.trees[0]];   // varied greens, one per tree
    // soft leaves on the grass: ONE small tiled pattern, so it stays cheap (no per-leaf features); under the roads, below the crowns
    if (!map.hasImage('leaves')) map.addImage('leaves', leafPattern(C.leaves), { pixelRatio: 2 });
    [['leaves-grass', 'landcover', ['==', ['get', 'class'], 'grass']], ['leaves-park', 'park', null]].forEach(([id, sl, filter]) => {
      if (!map.getSource('openmaptiles')) return;
      map.addLayer({ id, type: 'fill', source: 'openmaptiles', 'source-layer': sl, ...(filter ? { filter } : {}), minzoom: 15,
        paint: { 'fill-pattern': 'leaves', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, 1] } }, underRoads);
    });
    map.addLayer({ id: 'trees-flat', type: 'fill', source: 'trees', minzoom: 15, paint: { 'fill-color': treeColor, 'fill-opacity': 0.62 } }, underRoads);
    // each tree colour in 3 tiers: darker skirt, the tree's own green in the middle, lighter cap (fake sunlight from above)
    const tierColor = ['match', ['get', 'cc'], ...C.trees.flatMap((c, i) => [i * 3, mix(c, '#10281a', 0.22), i * 3 + 1, c, i * 3 + 2, mix(c, '#fffbd0', 0.2)]), C.trees[0]];
    add({ id: 'trees-3d', type: 'fill-extrusion', source: 'trees3d', minzoom: 15, layout: { visibility: 'none' },
      paint: { 'fill-extrusion-color': tierColor, 'fill-extrusion-height': ['get', 't'], 'fill-extrusion-base': ['get', 'b'], 'fill-extrusion-opacity': 0.94 } });
    add({ id: 'trunks-3d', type: 'fill-extrusion', source: 'trunks', minzoom: 16, layout: { visibility: 'none' },
      paint: { 'fill-extrusion-color': '#7a5a3c', 'fill-extrusion-height': ['get', 't'], 'fill-extrusion-base': 0 } });
  }
  if (src('crossings', data.crossings)) {                                   // zebra crossings: a row of stripes (IIIII), street level only
    // drawn UNDER our buildings (flat and 3D): a 3D wall now hides the stripes behind it instead of showing them through like a wall hack
    const under = map.getLayer('bldg-flat') ? 'bldg-flat' : BEFORE;
    const w = (a, b) => ['interpolate', ['exponential', 2], ['zoom'], 17, a, 20, b];   // widths double with every zoom level, so the stripes keep their real size
    map.addLayer({ id: 'cross-casing', type: 'line', source: 'crossings', minzoom: 17, layout: { 'line-cap': 'butt' }, paint: { 'line-color': C.casing, 'line-width': w(3.6, 28.8), 'line-opacity': 0.9 } }, under);
    map.addLayer({ id: 'cross-line', type: 'line', source: 'crossings', minzoom: 17, layout: { 'line-cap': 'butt' },
      paint: { 'line-color': ['match', ['get', 'k'],
        's', ['match', ['%', ['get', 'i'], 3], 0, C.red, 1, C.yellow, C.green],          // with traffic lights: red, yellow, green, red, ...
        'u', C.orange,                                                                   // without traffic lights: orange
        ['match', ['%', ['get', 'i'], 2], 0, C.mk1, C.mk2]], 'line-width': w(2.2, 17.6), 'line-opacity': 1 } }, under);
  }
  Object.entries(ICONS).forEach(([k, [emoji, color]]) => { if (!map.hasImage('ic-' + k)) map.addImage('ic-' + k, badge(emoji, color), { pixelRatio: 2 }); });
  const find = facadeFinder(data.buildings);
  const icons = (id, d, minzoom) => { if (src(id, d)) add({ id: id + '-dot', type: 'symbol', source: id, minzoom,
    layout: { 'icon-image': 'ic-' + id, 'icon-size': ['interpolate', ['linear'], ['zoom'], minzoom, 0.62, 19, 0.9, 21, 1.1], 'icon-allow-overlap': true, 'icon-ignore-placement': true } }); };
  icons('lamps', data.lamps, 17);
  icons('signals', data.signals, 17);
  icons('benches', data.benches, 17.5);
  icons('parking', data.parking, 16.5);
  icons('bus', data.bus, 16);
  if (src('lamps3d', data.lamps && timed('lamps', () => lamps3d(data.lamps, find)))) add({ id: 'lamps-3d', type: 'fill-extrusion', source: 'lamps3d', minzoom: 16.5, layout: { visibility: 'none' },
    paint: { 'fill-extrusion-color': ['match', ['get', 'c'], 'lamp', '#f6c744', 'plinth', '#38414a', C.pole], 'fill-extrusion-height': ['get', 't'], 'fill-extrusion-base': ['get', 'b'] } });
  if (src('signals3d', data.signals && timed('signals', () => signals3d(data.signals, find)))) add({ id: 'signals-3d', type: 'fill-extrusion', source: 'signals3d', minzoom: 16.5, layout: { visibility: 'none' },
    paint: { 'fill-extrusion-color': ['match', ['get', 'c'], 'signal', '#2b2f36', 'plinth', '#38414a', 'red', C.red, 'amber', C.yellow, 'green', C.green, C.pole], 'fill-extrusion-height': ['get', 't'], 'fill-extrusion-base': ['get', 'b'] } });
  if (src('benches3d', data.benches && timed('benches', () => benches3d(data.benches, find)))) add({ id: 'benches-3d', type: 'fill-extrusion', source: 'benches3d', minzoom: 17, layout: { visibility: 'none' },
    paint: { 'fill-extrusion-color': ['match', ['get', 'c'], 'seat', '#a9824f', '#3b434c'], 'fill-extrusion-height': ['get', 't'], 'fill-extrusion-base': ['get', 'b'] } });

  // which map layers belong to which switch, in flat 2D and in 3D
  const MAP = {
    buildings: { flat: ['bldg-flat'], d3: ['bldg-3d'] },
    trees:     { flat: ['trees-flat', 'leaves-grass', 'leaves-park'], d3: ['trees-3d', 'trunks-3d', 'leaves-grass', 'leaves-park'] },   // the leaf pattern is ground texture: it stays in 3D too
    lamps:     { flat: ['lamps-dot'], d3: ['lamps-3d'] },
    signals:   { flat: ['signals-dot'], d3: ['signals-3d'] },
    benches:   { flat: ['benches-dot'], d3: ['benches-3d'] },
    crossings: { flat: ['cross-casing', 'cross-line'], d3: ['cross-casing', 'cross-line'] },
    parking:   { flat: ['parking-dot'], d3: ['parking-dot'] },
    bus:       { flat: ['bus-dot'], d3: ['bus-dot'] },
    // the base map's own icons (shops, schools, playgrounds, transit); not our data
    basepoi:   { flat: ['poi_r1', 'poi_r7', 'poi_r20', 'poi_transit'], d3: ['poi_r1', 'poi_r7', 'poi_r20', 'poi_transit'] }
  };
  const all = new Set(Object.values(MAP).flatMap((m) => [...m.flat, ...m.d3]));
  return {
    // call whenever the 3D switch or a layer switch changes
    apply(on, view3d) {
      const show = new Set();
      for (const k of LAYER_KEYS) if (on[k]) (view3d ? MAP[k].d3 : MAP[k].flat).forEach((id) => show.add(id));
      all.forEach((id) => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', show.has(id) ? 'visible' : 'none'); });
    }
  };
}
