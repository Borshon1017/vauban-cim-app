// Official boundary of the Vauban-Esquermes district (Lille), simplified to about 4 m.
// Source: OpenStreetMap relation 2643242 (administrative boundary). Replace it if the client gives another boundary,
// and keep supabase/02_study_area.sql in sync (the server check is the real one).
export const VAUBAN_RING = [[3.02882,50.62259],[3.02971,50.6226],[3.03071,50.62201],[3.03353,50.62113],[3.03442,50.62064],[3.03495,50.62081],[3.03523,50.62101],[3.03867,50.62205],[3.04078,50.62279],[3.04219,50.62336],[3.04318,50.62386],[3.04027,50.6262],[3.04076,50.62662],[3.04328,50.62913],[3.04362,50.62895],[3.05216,50.63262],[3.0487,50.63446],[3.05292,50.63855],[3.05344,50.63912],[3.05362,50.63963],[3.05362,50.63988],[3.05336,50.64265],[3.05312,50.64319],[3.05285,50.64345],[3.04967,50.64612],[3.04848,50.64787],[3.04776,50.64779],[3.04577,50.64808],[3.03963,50.64499],[3.03858,50.64432],[3.03806,50.64387],[3.03753,50.64324],[3.03698,50.64229],[3.03674,50.64144],[3.03671,50.64091],[3.03678,50.63973],[3.03693,50.6389],[3.03877,50.63585],[3.03924,50.63562],[3.03937,50.63548],[3.04012,50.63498],[3.03758,50.63273],[3.03519,50.63046],[3.03394,50.62965],[3.03226,50.62816],[3.02965,50.62539],[3.02922,50.62486],[3.02905,50.62449],[3.02903,50.62412],[3.02914,50.62346],[3.02882,50.62259]];
export const BBOX = { w: 3.02882, s: 50.62064, e: 3.05362, n: 50.64808 };

// ray casting: is the point inside the district?
export function inVauban(lng, lat) {
  let inside = false;
  for (let i = 0, j = VAUBAN_RING.length - 1; i < VAUBAN_RING.length; j = i++) {
    const [xi, yi] = VAUBAN_RING[i], [xj, yj] = VAUBAN_RING[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Flat-earth metres around Lille: accurate to centimetres at this scale.
const M_LAT = 111320, M_LNG = M_LAT * Math.cos((50.634 * Math.PI) / 180);

// Closest point on the boundary to (lng, lat), and how far it is in metres.
export function nearestEdge(lng, lat) {
  let best = { d: Infinity, lng, lat };
  for (let i = 0; i < VAUBAN_RING.length - 1; i++) {
    const [x1, y1] = VAUBAN_RING[i], [x2, y2] = VAUBAN_RING[i + 1];
    const ax = (x2 - x1) * M_LNG, ay = (y2 - y1) * M_LAT, px = (lng - x1) * M_LNG, py = (lat - y1) * M_LAT;
    const t = Math.max(0, Math.min(1, (px * ax + py * ay) / (ax * ax + ay * ay || 1)));
    const d = Math.hypot(px - t * ax, py - t * ay);
    if (d < best.d) best = { d, lng: x1 + t * (x2 - x1), lat: y1 + t * (y2 - y1) };
  }
  return best;
}

// A GPS fix just outside the line is usually GPS error, not a person outside the district (JUNIA is ~40 m from
// the edge, and indoor fixes are often off by 50-150 m). If the fix is within its own accuracy of the district
// (capped), return a point a few metres inside the boundary to put the pin on; otherwise null.
export const EDGE_MAX_M = 250;
export function snapInside(lng, lat, accuracyM) {
  if (inVauban(lng, lat)) return { lng, lat, snapped: false };
  const e = nearestEdge(lng, lat);
  if (e.d > Math.min(Math.max(accuracyM || 0, 50), EDGE_MAX_M)) return null;
  // step inwards from the edge point, away from the fix, until we are clearly inside
  const ux = (e.lng - lng) * M_LNG, uy = (e.lat - lat) * M_LAT, n = Math.hypot(ux, uy) || 1;
  for (const step of [6, 12, 25, 40]) {
    const p = { lng: e.lng + (ux / n) * step / M_LNG, lat: e.lat + (uy / n) * step / M_LAT };
    if (inVauban(p.lng, p.lat)) return { ...p, snapped: true };
  }
  return null;
}

// Nothing outside the district is ever shown. A snapped square centre near the edge can fall a few metres outside,
// so a point is kept when it is inside or within TOLERANCE_M of the boundary.
export const TOLERANCE_M = 40;
export function nearVauban(lng, lat, toleranceM = TOLERANCE_M) {
  return inVauban(lng, lat) || nearestEdge(lng, lat).d <= toleranceM;
}
// FeatureCollection of points -> the same collection without the features outside the district
export function onlyInVauban(fc) {
  if (!fc || !Array.isArray(fc.features)) return fc;
  return { ...fc, features: fc.features.filter((f) => {
    const c = f && f.geometry && f.geometry.coordinates;
    return Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && nearVauban(c[0], c[1]);
  }) };
}
