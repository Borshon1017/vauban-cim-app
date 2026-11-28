-- Vauban-CIM · 07: public map rules (run once in Supabase -> SQL Editor on the live database; safe to run again)
--   1) a 50 m square shows from the first report (k_threshold = 1, was 3 different people)
--   2) a switch for a daily reset of the public map, OFF for now (map_today_only = 0: all reports show).
--      When switched on (1), the map shows only reports SENT today (Europe/Paris calendar day, created_at) and starts
--      empty at midnight Paris time. Obstacles follow the same rule (replaces their 30-day window while it is on).
-- It deletes NOTHING: every report stays in private.feedback / private.obstacles for the researchers.
-- Turn the daily reset on (e.g. once the app is fully hosted):  update private.settings set value = 1 where key = 'map_today_only';
-- Back to the 3-people rule:                                     update private.settings set value = 3 where key = 'k_threshold';

insert into private.settings (key, value) values ('k_threshold', 1)
on conflict (key) do update set value = excluded.value;
insert into private.settings (key, value) values ('map_today_only', 0)
on conflict (key) do nothing;   -- keeps the team's choice if the switch was already set

drop function if exists public.get_hotspots();
create or replace function public.get_hotspots(p_topic text default 'safety')
returns json
language sql stable security definer
set search_path = public, private, extensions
as $$
  with s as (
    select (select value from private.settings where key = 'k_threshold') as k,
           (select value from private.settings where key = 'grid_m')      as g,
           coalesce((select value from private.settings where key = 'map_today_only'), 0) as today_only,
           (date_trunc('day', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris') as day_start
  ),
  cells as (
    select st_snaptogrid(st_transform(f.geom, 2154), s.g) as cell,
           count(*)                                       as reports,
           round(avg(f.score)::numeric, 2)                as avg_score,
           mode() within group (order by f.category)      as top_category,
           round(avg((f.answers->>'count')::numeric))      as avg_count,        -- crowd: people around
           round(avg((f.answers->>'difficulty')::numeric), 1) as avg_difficulty, -- crowd: difficulty moving, 1..5
           -- up to 3 recent comments that the team approved, shown only for areas that pass the privacy rule
           coalesce(to_json((array_agg(f.improvement order by f.created_at desc)
                             filter (where f.comment_status = 'approved' and f.improvement is not null))[1:3]), '[]'::json) as comments
    from private.feedback f, s
    where f.status = 'approved' and f.topic = coalesce(p_topic, 'safety')
      and (s.today_only <> 1 or f.created_at >= s.day_start)
      and exists (select 1 from private.study_area z where st_contains(z.geom, f.geom))   -- only reports inside the current Vauban boundary
    group by 1, s.k
    having count(distinct f.session_id) >= s.k      -- k distinct people, not k reports
  )
  select json_build_object(
    'type', 'FeatureCollection',
    'features', coalesce(json_agg(json_build_object(
      'type', 'Feature',
      'geometry', st_asgeojson(st_transform(cell, 4326))::json,   -- snapped grid point = cell centre
      'properties', json_build_object(
          'reports', reports, 'avg_score', avg_score, 'top_category', top_category, 'avg_count', avg_count, 'avg_difficulty', avg_difficulty, 'comments', comments)
    )), '[]'::json))
  from cells;
$$;

-- the public map of obstacles: same emoji in the same ~10 m square are merged.
-- map_today_only = 1: only obstacles sent today (Paris day). Otherwise only those of the last obstacle_days days.
create or replace function public.get_obstacles()
returns json
language sql stable security definer
set search_path = public, private, extensions
as $$
  with s as (
    select (select value from private.settings where key = 'obstacle_grid_m') as g,
           (select value from private.settings where key = 'obstacle_days')    as d,
           coalesce((select value from private.settings where key = 'map_today_only'), 0) as today_only,
           (date_trunc('day', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris') as day_start
  ),
  cells as (
    select st_snaptogrid(st_transform(o.geom, 2154), s.g) as cell, o.emoji,
           count(*) as reports, max(o.occurred_at) as last_at
    from private.obstacles o, s
    where o.status = 'approved'
      and exists (select 1 from private.study_area z where st_contains(z.geom, o.geom))   -- only inside the current Vauban boundary
      and case when s.today_only = 1 then o.created_at >= s.day_start
               else o.occurred_at > now() - make_interval(days => s.d) end
    group by 1, 2
    order by max(o.occurred_at) desc
    limit 500
  )
  select json_build_object('type', 'FeatureCollection', 'features', coalesce(json_agg(json_build_object(
    'type', 'Feature',
    'geometry', st_asgeojson(st_transform(cell, 4326))::json,
    'properties', json_build_object('emoji', emoji, 'reports', reports, 'last_at', last_at)
  )), '[]'::json)) from cells;
$$;

-- grants (same as 01_schema.sql)
revoke execute on function public.get_hotspots(text) from public;
grant  execute on function public.get_hotspots(text) to anon, authenticated;
revoke execute on function public.get_obstacles() from public;
grant  execute on function public.get_obstacles() to anon, authenticated;
