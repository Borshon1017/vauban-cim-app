-- Vauban GO · 15: "time machine" (map for a date window), date of the latest report, and "Still there?" votes (2026-12-09).
-- Run it in Supabase -> SQL Editor. Safe to run again.
--
-- THIS FILE ONLY ADDS NEW OBJECTS. It does not change, replace, drop or re-sign any existing function, table, column,
-- constraint or policy. The older site build keeps calling get_hotspots(text, boolean), get_obstacles(boolean),
-- submit_feedback, submit_obstacle, get_blocked_areas and the admin_* functions, and they behave exactly as before.
--
-- New objects:
--   tables     private.report_votes (the answers to "Still there?"), private.vote_secret (one random salt, never shown)
--   settings   private.settings rows vote_no_hide, vote_no_per_hour, vote_yes_per_hour (insert ... on conflict do nothing)
--   functions  private.vote_key_cell, private.vote_key_spot            (group keys, same grid as the map)
--              public.get_time_range()                                 (date of the earliest report, Paris time)
--              public.get_hotspots_at(p_topic, p_from, p_to)           (Safety / Crowd squares for a time window)
--              public.get_obstacles_at(p_from, p_to)                   (Spots for a time window)
--              public.vote_report(p_group_key, p_still)                (a person answers "Still there?")
--
-- Group key (what the app sends back to vote_report):
--   Safety / Crowd square : 'safety:703300:7059650' or 'crowd:...'  = topic + Lambert-93 (EPSG:2154) coordinates of the grid point
--                           (st_snaptogrid with private.settings grid_m, the same grid as get_hotspots)
--   Spot                  : 'spot:703305:7059655:🌳'                  = grid point (obstacle_grid_m, 10 m) + emoji WITHOUT the invisible U+FE0F
--
-- Hide rule: a vote "No" (still = false) made at time v hides every report of that group whose occurred_at is BEFORE v.
-- Reports made after the vote show again. The hiding counts only from the vote time on: a map asked for a window that ends before
-- the vote (p_to < v.created_at) still shows those reports. Nothing is deleted: the team keeps every report and every vote.
-- private.settings vote_no_hide = number of "No" votes needed to hide (1 = one is enough).
--
-- Limits in vote_report (raises 'Too many votes'):
--   at most vote_no_per_hour (1) "No" per hour for the same anonymous session OR the same salted IP hash
--   at most vote_yes_per_hour (20) "Yes" per hour per session
--   an answer from the same session for the same group within 24 h is accepted silently, without a new row
-- The IP is read from the x-forwarded-for header (first entry). Only encode(digest(ip || salt, 'sha256'), 'hex') is stored, never the IP.
-- If the header is missing, only the session is checked.

create extension if not exists pgcrypto with schema extensions;   -- digest()
create schema if not exists private;

-- --------------------------------------------------------------- settings
insert into private.settings (key, value) values
  ('vote_no_hide', 1),         -- "No" votes needed to hide the older reports of a group
  ('vote_no_per_hour', 1),     -- max "No" per hour, per session and per IP hash
  ('vote_yes_per_hour', 20)    -- max "Yes" per hour, per session
on conflict (key) do nothing;

-- ----------------------------------------------------------------- tables
create table if not exists private.report_votes (
  id         uuid primary key default gen_random_uuid(),
  group_key  text        not null check (char_length(group_key) between 1 and 60),
  kind       text        not null check (kind in ('cell', 'spot')),
  topic      text,                                    -- 'safety' or 'crowd' for a square, null for a Spot
  still      boolean     not null,                    -- true = "Yes, still there / still like this", false = "No"
  session_id uuid        not null,                    -- anonymous auth id, not an identity
  ip_hash    text,                                    -- salted sha256 of the caller IP (hex), null when the IP is unknown. Never the IP itself.
  created_at timestamptz not null default now()
);
alter table private.report_votes enable row level security;     -- no policy: only the functions below read or write it
revoke all on private.report_votes from public, anon, authenticated;

create index if not exists report_votes_no_group   on private.report_votes (group_key, created_at) where still = false;   -- the hide rule
create index if not exists report_votes_session    on private.report_votes (session_id, created_at desc);                   -- hourly limits, repeats
create index if not exists report_votes_session_gk on private.report_votes (session_id, group_key, created_at desc);       -- one vote per group per 24 h
create index if not exists report_votes_no_ip      on private.report_votes (ip_hash, created_at) where still = false and ip_hash is not null;

-- one random salt, created once, never read by the app
create table if not exists private.vote_secret (
  id   int  primary key default 1 check (id = 1),
  salt text not null
);
alter table private.vote_secret enable row level security;      -- no policy
revoke all on private.vote_secret from public, anon, authenticated;
insert into private.vote_secret (id, salt)
values (1, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (id) do nothing;

-- ------------------------------------------------------------ group keys
create or replace function private.vote_key_cell(p_geom extensions.geometry, p_topic text, p_grid double precision)
returns text
language sql stable
set search_path = public, private, extensions
as $$
  select p_topic || ':' || round(st_x(c))::bigint::text || ':' || round(st_y(c))::bigint::text
  from (select st_snaptogrid(st_transform(p_geom, 2154), p_grid) as c) q;
$$;

create or replace function private.vote_key_spot(p_geom extensions.geometry, p_emoji text, p_grid double precision)
returns text
language sql stable
set search_path = public, private, extensions
as $$
  select 'spot:' || round(st_x(c))::bigint::text || ':' || round(st_y(c))::bigint::text || ':' || replace(p_emoji, chr(65039), '')
  from (select st_snaptogrid(st_transform(p_geom, 2154), p_grid) as c) q;
$$;

revoke execute on function private.vote_key_cell(extensions.geometry, text, double precision) from public, anon, authenticated;
revoke execute on function private.vote_key_spot(extensions.geometry, text, double precision) from public, anon, authenticated;

-- ------------------------------------------------------- get_time_range
-- Date (Paris) of the earliest report in either table, rejected ones left out. Today when there are none.
create or replace function public.get_time_range()
returns date
language sql stable security definer
set search_path = public, private, extensions
as $$
  select coalesce(
    (select min((d at time zone 'Europe/Paris')::date)
       from (select min(f.occurred_at) as d from private.feedback f where f.status <> 'rejected'
             union all
             select min(o.occurred_at)      from private.obstacles o where o.status <> 'rejected') q),
    (now() at time zone 'Europe/Paris')::date);
$$;

-- ------------------------------------------------------- get_hotspots_at
-- Same rules as get_hotspots in 09_today_param.sql (Vauban boundary, k distinct people, approved comments, grid_m, approved status, same JSON),
-- plus: only reports with p_from <= occurred_at <= p_to (null p_from = no start, null p_to = now), the "No" vote hide rule,
-- and three new properties: group_key, last_at, first_at (over the reports that are shown).
-- The team switch map_today_only is not used here: the time window replaces it.
create or replace function public.get_hotspots_at(
  p_topic text default 'safety',
  p_from  timestamptz default null,
  p_to    timestamptz default null)
returns json
language sql stable security definer
set search_path = public, private, extensions
as $$
  with s as (
    select (select value from private.settings where key = 'k_threshold') as k,
           (select value from private.settings where key = 'grid_m')      as g,
           coalesce((select value from private.settings where key = 'vote_no_hide'), 1) as hide_n,
           coalesce(p_topic, 'safety') as tp,
           coalesce(p_to, now())       as t_to
  ),
  base as (
    select c.cell,
           s.tp || ':' || round(st_x(c.cell))::bigint::text || ':' || round(st_y(c.cell))::bigint::text as gkey,
           f.session_id, f.score, f.category, f.answers, f.improvement, f.comment_status, f.created_at, f.occurred_at,
           s.hide_n, s.t_to
    from private.feedback f
    cross join s
    cross join lateral (select st_snaptogrid(st_transform(f.geom, 2154), s.g) as cell) c
    where f.status = 'approved' and f.topic = s.tp
      and (p_from is null or f.occurred_at >= p_from)
      and f.occurred_at <= s.t_to
      and exists (select 1 from private.study_area z where st_contains(z.geom, f.geom))   -- only reports inside the current Vauban boundary
  ),
  shown as (
    select b.* from base b
    where (select count(*) from private.report_votes v
           where v.group_key = b.gkey and v.still = false
             and v.created_at <= b.t_to              -- a vote only counts from its own time on
             and v.created_at >  b.occurred_at) < b.hide_n
  ),
  cells as (
    select cell, gkey,
           count(*)                                       as reports,
           round(avg(score)::numeric, 2)                  as avg_score,
           mode() within group (order by category)        as top_category,
           round(avg((answers->>'count')::numeric))       as avg_count,
           round(avg((answers->>'difficulty')::numeric), 1) as avg_difficulty,
           coalesce(to_json((array_agg(improvement order by created_at desc)
                             filter (where comment_status = 'approved' and improvement is not null))[1:3]), '[]'::json) as comments,
           max(occurred_at) as last_at,
           min(occurred_at) as first_at
    from shown, s
    group by cell, gkey, s.k
    having count(distinct session_id) >= s.k      -- k distinct people, not k reports
  )
  select json_build_object(
    'type', 'FeatureCollection',
    'features', coalesce(json_agg(json_build_object(
      'type', 'Feature',
      'geometry', st_asgeojson(st_transform(cell, 4326))::json,   -- snapped grid point = cell centre
      'properties', json_build_object(
          'reports', reports, 'avg_score', avg_score, 'top_category', top_category, 'avg_count', avg_count, 'avg_difficulty', avg_difficulty,
          'comments', comments, 'group_key', gkey, 'last_at', last_at, 'first_at', first_at)
    )), '[]'::json))
  from cells;
$$;

-- ------------------------------------------------------ get_obstacles_at
-- Same rules as get_obstacles in 13_emoji_allow_all.sql (approved, inside Vauban, obstacle_grid_m, 30-day life = obstacle_days, max 500, same JSON),
-- but the 30 days are counted back from p_to instead of now(). Plus the window, the hide rule, group_key, first_at.
create or replace function public.get_obstacles_at(
  p_from timestamptz default null,
  p_to   timestamptz default null)
returns json
language sql stable security definer
set search_path = public, private, extensions
as $$
  with s as (
    select (select value from private.settings where key = 'obstacle_grid_m') as g,
           (select value from private.settings where key = 'obstacle_days')    as d,
           coalesce((select value from private.settings where key = 'vote_no_hide'), 1) as hide_n,
           coalesce(p_to, now()) as t_to
  ),
  base as (
    select c.cell, o.emoji, o.occurred_at,
           'spot:' || round(st_x(c.cell))::bigint::text || ':' || round(st_y(c.cell))::bigint::text || ':' || replace(o.emoji, chr(65039), '') as gkey,
           s.hide_n, s.t_to
    from private.obstacles o
    cross join s
    cross join lateral (select st_snaptogrid(st_transform(o.geom, 2154), s.g) as cell) c
    where o.status = 'approved'
      and exists (select 1 from private.study_area z where st_contains(z.geom, o.geom))   -- only inside the current Vauban boundary
      and (p_from is null or o.occurred_at >= p_from)
      and o.occurred_at <= s.t_to
      and o.occurred_at > s.t_to - make_interval(days => s.d)
  ),
  shown as (
    select b.* from base b
    where (select count(*) from private.report_votes v
           where v.group_key = b.gkey and v.still = false
             and v.created_at <= b.t_to
             and v.created_at >  b.occurred_at) < b.hide_n
  ),
  cells as (
    select cell, emoji, gkey, count(*) as reports, max(occurred_at) as last_at, min(occurred_at) as first_at
    from shown
    group by cell, emoji, gkey
    order by max(occurred_at) desc
    limit 500
  )
  select json_build_object('type', 'FeatureCollection', 'features', coalesce(json_agg(json_build_object(
    'type', 'Feature',
    'geometry', st_asgeojson(st_transform(cell, 4326))::json,
    'properties', json_build_object('emoji', emoji, 'reports', reports, 'last_at', last_at, 'first_at', first_at, 'group_key', gkey)
  )), '[]'::json)) from cells;
$$;

-- ------------------------------------------------------------ vote_report
-- Returns true when a vote was recorded, false when it was a repeat (same session, same group, within 24 h).
create or replace function public.vote_report(p_group_key text, p_still boolean)
returns boolean
language plpgsql security definer
set search_path = public, private, extensions
as $$
declare
  uid      uuid := auth.uid();
  v_kind   text;
  v_topic  text;
  v_m      text[];
  v_g      double precision;
  v_center extensions.geometry;
  v_ok     boolean;
  v_hdr    text;
  v_ip     text;
  v_salt   text;
  v_hash   text;
  v_no_max int := coalesce((select value from private.settings where key = 'vote_no_per_hour'), 1);
  v_yes_max int := coalesce((select value from private.settings where key = 'vote_yes_per_hour'), 20);
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if p_still is null then raise exception 'Invalid vote'; end if;
  if p_group_key is null or char_length(p_group_key) > 60 or p_group_key ~ '[[:cntrl:]<>&"'']' then raise exception 'Invalid group'; end if;

  -- the key must have one of the two formats, and some approved report inside Vauban must map to it
  if p_group_key ~ '^(safety|crowd):-?[0-9]{1,9}:-?[0-9]{1,9}$' then
    v_kind := 'cell';
    v_m := string_to_array(p_group_key, ':');
    v_topic := v_m[1];
    v_g := (select value from private.settings where key = 'grid_m');
    v_center := st_transform(st_setsrid(st_makepoint(v_m[2]::double precision, v_m[3]::double precision), 2154), 4326);
    select exists (
      select 1 from private.feedback f
      where f.status = 'approved' and f.topic = v_topic
        and f.geom && st_expand(v_center, 0.002)                                   -- index first (about 150 m), then the exact key
        and private.vote_key_cell(f.geom, f.topic, v_g) = p_group_key
        and exists (select 1 from private.study_area z where st_contains(z.geom, f.geom))
    ) into v_ok;
  else
    v_m := regexp_match(p_group_key, '^spot:(-?[0-9]{1,9}):(-?[0-9]{1,9}):(.{1,12})$');
    if v_m is null then raise exception 'Invalid group'; end if;
    v_kind := 'spot';
    v_topic := null;
    v_g := (select value from private.settings where key = 'obstacle_grid_m');
    v_center := st_transform(st_setsrid(st_makepoint(v_m[1]::double precision, v_m[2]::double precision), 2154), 4326);
    select exists (
      select 1 from private.obstacles o
      where o.status = 'approved'
        and o.geom && st_expand(v_center, 0.002)
        and private.vote_key_spot(o.geom, o.emoji, v_g) = p_group_key
        and exists (select 1 from private.study_area z where st_contains(z.geom, o.geom))
    ) into v_ok;
  end if;
  if not coalesce(v_ok, false) then raise exception 'Invalid group'; end if;

  -- caller IP: first entry of x-forwarded-for. Only a salted hash is kept. No header = session check only.
  v_hdr := nullif(current_setting('request.headers', true), '');
  if v_hdr is not null then
    begin
      v_ip := nullif(trim(split_part(v_hdr::json ->> 'x-forwarded-for', ',', 1)), '');
    exception when others then
      v_ip := null;
    end;
  end if;
  if v_ip is not null then
    select salt into v_salt from private.vote_secret where id = 1;
    if v_salt is null then raise exception 'Vote setup missing'; end if;
    v_hash := encode(digest(v_ip || v_salt, 'sha256'), 'hex');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(uid::text, 7));
  if v_hash is not null then perform pg_advisory_xact_lock(hashtextextended(v_hash, 8)); end if;

  -- a repeat answer for the same group within 24 h is accepted silently
  if exists (select 1 from private.report_votes
             where session_id = uid and group_key = p_group_key and created_at > now() - interval '24 hours') then
    return false;
  end if;

  if p_still = false then
    if (select count(*) from private.report_votes
        where still = false and created_at > now() - interval '1 hour'
          and (session_id = uid or (v_hash is not null and ip_hash = v_hash))) >= v_no_max then
      raise exception 'Too many votes';
    end if;
  else
    if (select count(*) from private.report_votes
        where still = true and session_id = uid and created_at > now() - interval '1 hour') >= v_yes_max then
      raise exception 'Too many votes';
    end if;
  end if;

  insert into private.report_votes (group_key, kind, topic, still, session_id, ip_hash)
  values (p_group_key, v_kind, v_topic, p_still, uid, v_hash);
  return true;
end $$;

-- ------------------------------------------------------------------ grants
revoke execute on function public.get_time_range()                                     from public;
revoke execute on function public.get_hotspots_at(text, timestamptz, timestamptz)       from public;
revoke execute on function public.get_obstacles_at(timestamptz, timestamptz)            from public;
grant  execute on function public.get_time_range()                                     to anon, authenticated;
grant  execute on function public.get_hotspots_at(text, timestamptz, timestamptz)       to anon, authenticated;
grant  execute on function public.get_obstacles_at(timestamptz, timestamptz)            to anon, authenticated;

revoke execute on function public.vote_report(text, boolean) from public;
revoke execute on function public.vote_report(text, boolean) from anon;
grant  execute on function public.vote_report(text, boolean) to authenticated;     -- anonymous sign-in users use the "authenticated" role
