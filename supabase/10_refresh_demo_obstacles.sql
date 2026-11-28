-- Vauban GO · 10: refresh the DEMO obstacles so they show on the map again.
-- Obstacles stay on the public map for 30 days (setting obstacle_days); the demo ones had expired.
-- This removes only the old demo obstacles (is_demo = true) and adds the same 12 again, dated today.
-- Real obstacles from people are not touched. Run it in Supabase -> SQL Editor (again whenever the demo expires).

delete from private.obstacles where is_demo;

insert into private.obstacles (geom, emoji, age_group, source, occurred_at, time_of_day, status, consent_version, session_id, is_demo, created_at)
select extensions.st_setsrid(extensions.st_makepoint(o.lon, o.lat), 4326), o.emoji, '18_25', 'here_now', t.ts, 'afternoon', 'approved', 'demo', gen_random_uuid(), true, t.ts
from (values
  (3.04495, 50.63350, '🚧'), (3.04520, 50.63362, '🚗'), (3.04310, 50.63680, '🕳️'), (3.04335, 50.63665, '🗑️'),
  (3.04890, 50.63220, '🛴'), (3.04905, 50.63232, '🛴'), (3.04400, 50.63420, '🌳'), (3.04750, 50.63720, '💧'),
  (3.04600, 50.63300, '⛔'), (3.04180, 50.63150, '🚲'), (3.04250, 50.63250, '📦'), (3.04050, 50.63600, '🏗️')
) as o(lon, lat, emoji)
cross join lateral (select (date_trunc('day', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris') + random() * (now() - (date_trunc('day', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris')) as ts where o.lon > 0) as t;
