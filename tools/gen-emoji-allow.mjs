// Builds the Spots emoji allow-list from the official Unicode file emoji-test.txt (plain data, never executed).
//   node tools/gen-emoji-allow.mjs [path/to/emoji-test.txt]
// Source: https://unicode.org/Public/emoji/latest/emoji-test.txt (download it yourself, then pass its path).
// Writes: src/emoji-allow.js, supabase/13_emoji_allow_all.sql and the allow-list block of supabase/01_schema.sql.
// Only fully-qualified entries without skin tones are read. Then groups, subgroups, names and single emojis are removed (see below).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = process.argv[2] || '/private/tmp/claude-501/-Users-alfred-YES/eeb9b78b-d47b-4687-bd9e-5178d9ab98bb/scratchpad/data/emoji-test.txt';
const MAX_VERSION = 15.0;                 // older phones show newer emojis as an empty box

/* ---------- what is left out (and why) ---------- */
const DROP_GROUPS = new Set(['Smileys & Emotion',   // faces, hearts and the other emotion symbols (the feeling slider draws its own faces)
  'People & Body',   // hand gestures (incl. the rude ones), body parts, people, skin tones
  'Component',                                  // skin tones, hair parts
  'Flags']);                                    // all flags (political)
const DROP_SUBGROUPS = new Set([
  'place-religious', 'religion',                // churches, mosques, temples, religious symbols
  'zodiac', 'gender',                           // star signs (belief), gender symbols
  'money', 'currency',                          // cash, cards, coins, currency signs
  'medical',                                    // pills, syringe, blood, stethoscope
  'keycap', 'alphanum',                         // digits and letters (they trip the "no letters or digits" rule); buttons like 🔞
  'face-tongue']);                              // tongue faces (tongue is a body part, flirty)
// by English name (CLDR short name): suggestive, violent, rude, drugs, alcohol, death, gambling, hate
const DROP_NAME = /smirk|kiss|\blips?\b|tongue|drool|hot face|woozy|sweat droplets|vomit|money|clown|pile of poo|\bogre\b|goblin|\bimp\b|horns|skull|bomb|firecracker|blood|cursing|symbols on mouth|eggplant|peach|banana|hot pepper|cucumber|taco|hot dog|kitchen knife|dagger|crossed swords|pistol|\bgun\b|\baxe\b|bow and arrow|shield|\bsaw\b|razor|military|cigarette|\bpill\b|syringe|beer|wine|cocktail|tropical drink|champagne|popping cork|\bsake\b|clinking|tumbler|coffin|funeral urn|headstone|crystal ball|nazar|hamsa|prayer beads|diya|slot machine|red envelope|love hotel|wedding|bikini|swimsuit|briefs|chains|eye in speech|heart on fire|heart with arrow|no one under eighteen/i;
const KEEP_EMOJI = new Set(['🎲', '🧉', '🍵', '☕', '🫖', '🧋', '🅿']);   // dice, mate, tea, coffee, bubble tea and the parking sign stay

/* ---------- the 16 presets (labels live in src/i18n.js as obs.<id>) and the 40 older extras with their French label ---------- */
const PRESETS = [['🚧', 'construction'], ['🕳️', 'pothole'], ['🚗', 'car'], ['🛴', 'scooter'], ['🚲', 'bike'], ['🗑️', 'bins'], ['🌳', 'tree'], ['💧', 'water'],
  ['🧊', 'ice'], ['🪨', 'debris'], ['🏗️', 'works'], ['📦', 'boxes'], ['🪧', 'sign'], ['⛔', 'blocked'], ['⚠️', 'warning'], ['🧱', 'wall']];
const FR = { '🌷': 'Fleurs', '🍂': 'Feuilles mortes', '🌿': 'Verdure', '🌲': 'Sapin', '☀': 'Soleil', '🌧': 'Pluie', '❄': 'Neige', '🌈': 'Arc-en-ciel',
  '🌙': 'Nuit', '🚌': 'Bus', '🚶': 'Piéton', '🚋': 'Tram', '🚏': 'Arrêt de bus', '🪑': 'Banc', '💡': 'Lampadaire', '🚦': 'Feu tricolore', '🅿': 'Parking', '♿': 'Accès PMR',
  '☕': 'Café', '🏫': 'École', '🏪': 'Commerce', '⛲': 'Fontaine', '🎨': 'Art', '🎵': 'Musique', '🏠': 'Logement', '⚽': 'Terrain de sport', '🛝': 'Aire de jeux',
  '📍': 'Repère', '🎉': 'Événement', '🐦': 'Oiseaux', '🐕': 'Chien', '✨': 'Propre ou joli', '🔊': 'Bruit',
  '🔇': 'Calme', '✅': 'Pratique', '❓': 'Question' };
const GROUP_META = {   // tab icon and a short id per group
  'Animals & Nature': ['nature', '🌳'], 'Food & Drink': ['food', '🍎'], 'Travel & Places': ['travel', '🚗'],
  'Activities': ['activities', '⚽'], 'Objects': ['objects', '💡'], 'Symbols': ['symbols', '❤']
};

const strip = (s) => s.replace(/️/g, '');
const lines = readFileSync(src, 'utf8').split('\n');
let group = '', sub = '';
const groups = new Map(), dropped = [];
let seen = 0;
for (const ln of lines) {
  if (ln.startsWith('# group:')) { group = ln.slice(8).trim(); continue; }
  if (ln.startsWith('# subgroup:')) { sub = ln.slice(11).trim(); continue; }
  if (!ln || ln[0] === '#') continue;
  const m = ln.match(/^([0-9A-F ]+?)\s*;\s*([a-z-]+)\s*#\s*(\S+)\s+E(\d+\.\d+)\s+(.*)$/);
  if (!m || m[2] !== 'fully-qualified') continue;
  const [, , , emoji, ver, name] = m;
  if (/skin tone/i.test(name)) continue;
  seen++;
  if (Number(ver) > MAX_VERSION) { dropped.push([emoji, name, 'newer than E' + MAX_VERSION]); continue; }
  const bare = strip(emoji);
  let why = '';
  if (DROP_GROUPS.has(group)) why = 'group ' + group;
  else if (DROP_SUBGROUPS.has(sub)) why = 'subgroup ' + sub;
  else if (DROP_NAME.test(name)) why = 'name (' + name.match(DROP_NAME)[0] + ')';
  else if (/[\p{L}\p{N}\s<>&"']/u.test(bare)) why = 'letter or digit';
  if (why && KEEP_EMOJI.has(bare)) why = '';
  if (why) { dropped.push([emoji, name, why]); continue; }
  if (!groups.has(group)) groups.set(group, []);
  groups.get(group).push([emoji, name]);
}
// the presets always stay, whatever the rules say
const presetSet = new Set(PRESETS.map(([e]) => strip(e)));
for (const [g, arr] of groups) groups.set(g, arr.filter(([e]) => !presetSet.has(strip(e))));
const names = new Map(); for (const arr of groups.values()) arr.forEach(([e, n]) => names.set(strip(e), n));
const presetNames = new Map();
for (const ln of lines) { const m = ln.match(/;\s*fully-qualified\s*#\s*(\S+)\s+E\d+\.\d+\s+(.*)$/); if (m && presetSet.has(strip(m[1]))) presetNames.set(strip(m[1]), m[2]); }

const order = Object.keys(GROUP_META);
const groupData = order.filter((g) => groups.has(g)).map((g) => ({ id: GROUP_META[g][0], icon: GROUP_META[g][1], items: groups.get(g) }));
const total = groupData.reduce((s, g) => s + g.items.length, 0) + PRESETS.length;

/* ---------- src/emoji-allow.js ---------- */
const packed = groupData.map((g) => `  { id: '${g.id}', icon: '${g.icon}', data: ${JSON.stringify(g.items.map(([e, n]) => e + ' ' + n).join('\n'))} }`).join(',\n');
const js = `// GENERATED by tools/gen-emoji-allow.mjs from the Unicode emoji-test.txt (emoji up to E${MAX_VERSION}). Do not edit by hand.
// The only emojis allowed for Spots ("Repères"): ${total} in all. One list for the form (main.js), the local database (localdb.js)
// and the server (supabase/13_emoji_allow_all.sql and 01_schema.sql, private.allowed_emoji).
// Left out: people, body parts, hand gestures, flags, religious places and symbols, star signs, sexual or rude symbols, weapons,
// drugs, alcohol, tobacco, money and gambling, death and gore, hate, digits and letters. See tools/gen-emoji-allow.mjs for the rules.
// Entries with \`id\` use the text key obs.<id> (i18n.js); the others carry the CLDR English name (n) and sometimes a French one (fr).
export const EMOJI_PRESETS = [
${PRESETS.map(([e, id]) => `  { e: '${e}', id: '${id}' }`).join(',\n')}
];
// one string per category, one emoji per line: "emoji name". Parsed only when needed.
const GROUPS = [
${packed}
];
const FR_NAMES = ${JSON.stringify(FR)};
export const EMOJI_GROUPS = GROUPS.map((g) => ({ id: g.id, icon: g.icon, count: g.data.split('\\n').length }));
// '☀' and '☀️' are the same emoji: compare without the variation selector U+FE0F
export const normEmoji = (s) => String(s ?? '').replace(/\\uFE0F/g, '');
const parsed = new Map();
export function emojiGroupItems(id) {                    // [{ e, n, fr? }] of one category
  if (!parsed.has(id)) {
    const g = GROUPS.find((x) => x.id === id);
    parsed.set(id, g ? g.data.split('\\n').map((ln) => { const i = ln.indexOf(' '), e = ln.slice(0, i), x = { e, n: ln.slice(i + 1) }; const f = FR_NAMES[normEmoji(e)]; if (f) x.fr = f; return x; }) : []);
  }
  return parsed.get(id);
}
let allowed = null, byEmoji = null;
function build() {
  byEmoji = new Map();
  EMOJI_PRESETS.forEach((x) => byEmoji.set(normEmoji(x.e), x));
  GROUPS.forEach((g) => emojiGroupItems(g.id).forEach((x) => byEmoji.set(normEmoji(x.e), x)));
  allowed = new Set(byEmoji.keys());
}
export const isAllowedEmoji = (s) => { if (typeof s !== 'string') return false; if (!allowed) build(); return allowed.has(normEmoji(s)); };
export const findEmoji = (s) => { if (!byEmoji) build(); return byEmoji.get(normEmoji(s)) || null; };
export const EMOJI_COUNT = ${total};
`;
writeFileSync(join(root, 'src/emoji-allow.js'), js);

/* ---------- SQL ---------- */
const all = [...PRESETS.map(([e]) => strip(e)), ...groupData.flatMap((g) => g.items.map(([e]) => strip(e)))];
const uniq = [...new Set(all)];
const rows = []; for (let i = 0; i < uniq.length; i += 8) rows.push('  ' + uniq.slice(i, i + 8).map((e) => `('${e}')`).join(', '));
const block = `-- BEGIN emoji allow-list (generated by tools/gen-emoji-allow.mjs, ${uniq.length} emojis)
insert into private.allowed_emoji (emoji) values
${rows.join(',\n')}
on conflict (emoji) do nothing;
-- END emoji allow-list`;
const sql13 = `-- Vauban GO · 13: Spots accept (almost) all emojis (2026-11-28).
-- Run it in Supabase -> SQL Editor AFTER 11_neutral_spots.sql. Safe to run again. It deletes nothing: stored obstacles keep their emoji.
--  1. fills private.allowed_emoji with the full list of src/emoji-allow.js (${uniq.length} emojis, Unicode up to E${MAX_VERSION})
--  2. recreates public.submit_obstacle (same signature, grants and security). The only change: the old "no letter or digit" test
--     (a regex that some database locales apply to symbols such as the parking sign) is dropped; the allow-list is the real check.
-- Left out of the list: people and body parts, hand gestures, flags, religious places and symbols, star signs, sexual or rude symbols, weapons,
-- drugs, alcohol, tobacco, money and gambling, death and gore, hate, digits and letters.
-- To block one emoji later:  delete from private.allowed_emoji where emoji = '🎲';   To allow one:  insert into private.allowed_emoji (emoji) values ('🎈');  (without the invisible U+FE0F)

create table if not exists private.allowed_emoji (emoji text primary key);
alter table private.allowed_emoji enable row level security;   -- no policy: only the function (security definer) and the dashboard read it
${block}

@@OBSTACLE_FN@@
`;
// the function text comes from 01_schema.sql so both stay identical
let schema = readFileSync(join(root, 'supabase/01_schema.sql'), 'utf8');
const fnStart = schema.indexOf('drop function if exists public.submit_obstacle(');
const grantEnd = schema.indexOf('to authenticated;', schema.indexOf('grant  execute on function public.submit_obstacle')) + 'to authenticated;'.length;
if (fnStart < 0 || grantEnd < fnStart) throw new Error('submit_obstacle not found in 01_schema.sql');
if (schema.includes('-- BEGIN emoji allow-list')) {
  schema = schema.replace(/-- BEGIN emoji allow-list[\s\S]*?-- END emoji allow-list/, () => block);
} else {
  const a = schema.indexOf('insert into private.allowed_emoji'), b = schema.indexOf('on conflict (emoji) do nothing;', a) + 'on conflict (emoji) do nothing;'.length;
  if (a < 0) throw new Error('allow-list insert not found in 01_schema.sql');
  schema = schema.slice(0, a) + block + schema.slice(b);
}
const fn = schema.slice(schema.indexOf('drop function if exists public.submit_obstacle('), schema.indexOf('to authenticated;', schema.indexOf('grant  execute on function public.submit_obstacle')) + 'to authenticated;'.length);
writeFileSync(join(root, 'supabase/01_schema.sql'), schema);
writeFileSync(join(root, 'supabase/13_emoji_allow_all.sql'), sql13.replace('@@OBSTACLE_FN@@', () => fn));

/* ---------- report ---------- */
console.log(`read ${seen} fully-qualified emojis without skin tones; kept ${uniq.length} (16 presets + ${uniq.length - 16}); dropped ${dropped.length}`);
const by = {}; dropped.forEach(([e, n, w]) => { const k = w.replace(/\(.*\)/, '').trim(); (by[k] ||= []).push(e); });
for (const [k, v] of Object.entries(by)) console.log(`  ${k}: ${v.length}`);
console.log('per tab:', groupData.map((g) => `${g.id}=${g.items.length}`).join(' '));
if (process.argv.includes('--dump')) console.log(dropped.map((d) => d.join('\t')).join('\n'));   // every dropped emoji with its name and reason
