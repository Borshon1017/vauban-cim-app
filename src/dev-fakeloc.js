// Development only: pretend the device is somewhere else, to test the location features.
//   ?fakeloc            -> inside Vauban (near JUNIA)
//   ?fakeloc=50.637,3.063 -> any "lat,lng"
//   ?fakeloc=far        -> Paris (outside the map)
// Alt+click on the map moves the fake position there (the "my location" dot follows).
// Never included in the production build (main.js imports it only when import.meta.env.DEV is true).
const PRESETS = { '': [50.6335, 3.045], vauban: [50.6335, 3.045], out: [50.637, 3.063], far: [48.8566, 2.3522] };

export function installFakeLocation() {
  const q = new URLSearchParams(location.search);
  if (!q.has('fakeloc') || !navigator.geolocation) return null;
  const v = (q.get('fakeloc') || '').trim().toLowerCase();
  let pos = PRESETS[v] || v.split(',').map(Number);
  if (pos.length !== 2 || pos.some((n) => !Number.isFinite(n))) pos = PRESETS.vauban;
  const watchers = new Map(); let nextId = 1;
  const make = () => ({ coords: { latitude: pos[0], longitude: pos[1], accuracy: 15, altitude: null, altitudeAccuracy: null, heading: null, speed: null }, timestamp: Date.now() });
  const geo = navigator.geolocation;
  geo.getCurrentPosition = (ok) => { setTimeout(() => ok(make()), 300); };
  geo.watchPosition = (ok) => { const id = nextId++; watchers.set(id, ok); setTimeout(() => watchers.has(id) && ok(make()), 300); return id; };
  geo.clearWatch = (id) => { watchers.delete(id); };
  console.info('[dev] fake location on:', pos.join(', '), '(Alt+click the map to move it)');
  return {
    moveTo(lat, lng) { pos = [lat, lng]; watchers.forEach((ok) => ok(make())); },
  };
}
