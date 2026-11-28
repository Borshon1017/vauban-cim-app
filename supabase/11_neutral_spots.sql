-- Vauban GO · 11: neutral wording + Spots emoji allow-list (2026-11-28).
-- Run it in Supabase -> SQL Editor. Safe to run again. It deletes nothing: stored obstacles keep their emoji.
--  1. creates private.allowed_emoji (the same list as src/emoji-allow.js) and fills it
--  2. recreates public.submit_obstacle (same signature, grants and security) so it refuses any emoji not in that list
--  3. gives the Safety / Crowd items neutral names (codes unchanged)
-- To allow one more emoji later: insert into private.allowed_emoji (emoji) values ('🎈');  (without the invisible U+FE0F)

-- Spots (obstacles): the only emojis people may send. Same list as src/emoji-allow.js. Stored WITHOUT the variation selector U+FE0F,
-- and the function removes it from what it receives, so '☀' and '☀️' both match.
create table if not exists private.allowed_emoji (emoji text primary key);
alter table private.allowed_emoji enable row level security;   -- no policy: only the function (security definer) and the dashboard read it
insert into private.allowed_emoji (emoji) values
  ('🚧'), ('🕳'), ('🚗'), ('🛴'), ('🚲'), ('🗑'), ('🌳'), ('💧'),
  ('🧊'), ('🪨'), ('🏗'), ('📦'), ('🪧'), ('⛔'), ('⚠'), ('🧱'),
  ('🌷'), ('🍂'), ('🌿'), ('🌲'), ('☀'), ('🌧'), ('❄'), ('💨'),
  ('🌈'), ('🌙'), ('🚌'), ('🚶'), ('🚋'), ('🚏'), ('🪑'), ('💡'),
  ('🚦'), ('🅿'), ('♿'), ('☕'), ('🏫'), ('🏪'), ('⛲'), ('🎨'),
  ('🎵'), ('🏠'), ('⚽'), ('🛝'), ('📍'), ('🎉'), ('🐦'), ('🐕'),
  ('🙂'), ('😐'), ('🙁'), ('✨'), ('🔊'), ('🔇'), ('✅'), ('❓')
on conflict (emoji) do nothing;

create or replace function public.submit_obstacle(
  p_lat double precision, p_lon double precision,
  p_age_group text, p_emoji text,
  p_source text default 'here_now',
  p_occurred_date date default null,
  p_time_of_day text default null,
  p_occurred_time time default null,
  p_accuracy_m real default null,
  p_consent_version text default null
) returns uuid
language plpgsql security definer
set search_path = public, private, extensions
as $$
declare
  pt     geometry := st_setsrid(st_makepoint(p_lon, p_lat), 4326);
  uid    uuid := auth.uid();
  maxph  int  := (select value from private.settings where key = 'max_obstacles_per_hour');
  w      record;
  new_id uuid;
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if p_lat is null or p_lon is null or p_lat not between -90 and 90 or p_lon not between -180 and 180 then raise exception 'Invalid location'; end if;
  if p_source is null or p_source not in ('here_now', 'remembered') then raise exception 'Invalid report type'; end if;
  if p_age_group is null or p_age_group not in ('under_18','18_25','26_plus') then raise exception 'Invalid answers'; end if;
  -- one emoji from the allow-list (private.allowed_emoji); the variation selector U+FE0F is ignored when comparing
  if p_emoji is null or char_length(p_emoji) not between 1 and 12 or p_emoji ~ '[[:alnum:][:space:]<>&"'']' or p_emoji ~ '^[\u0001-\u007f]*$'
     or not exists (select 1 from private.allowed_emoji a where a.emoji = replace(p_emoji, chr(65039), '')) then
    raise exception 'Invalid emoji';
  end if;
  if p_consent_version is null or char_length(p_consent_version) > 20 then raise exception 'Consent required'; end if;
  if not exists (select 1 from private.study_area a where st_contains(a.geom, pt)) then raise exception 'This location is outside the Vauban area'; end if;

  perform pg_advisory_xact_lock(hashtextextended(uid::text, 1));
  if (select count(*) from private.obstacles where session_id = uid and created_at > now() - interval '1 hour') >= maxph then
    raise exception 'Too many reports, please try again later';
  end if;

  select * into w from private.resolve_when(p_source, p_occurred_date, p_time_of_day, p_occurred_time);

  insert into private.obstacles (geom, emoji, age_group, source, occurred_at, time_of_day, accuracy_m, status, consent_version, session_id)
  values (pt, p_emoji, p_age_group, p_source, w.occ, w.tod,
          case when p_source = 'here_now' and p_accuracy_m between 0 and 5000 then p_accuracy_m end,
          case when (select value from private.settings where key = 'obstacles_auto_approve') = 1 then 'approved' else 'pending' end,
          p_consent_version, uid)
  returning id into new_id;
  return new_id;
end $$;

revoke execute on function public.submit_obstacle(double precision, double precision, text, text, text, date, text, time, real, text) from public;
revoke execute on function public.submit_obstacle(double precision, double precision, text, text, text, date, text, time, real, text) from anon;
grant  execute on function public.submit_obstacle(double precision, double precision, text, text, text, date, text, time, real, text) to authenticated;

-- neutral item names (the app shows these when it reads them from the database)
update public.categories set label = 'Lighting',      label_fr = 'Éclairage'            where code = 'lighting';
update public.categories set label = 'Narrow or enclosed street', label_fr = 'Rue étroite ou fermée' where code = 'enclosed';
update public.categories set label = 'Nothing in particular, it feels fine here', label_fr = 'Rien de particulier, ça va ici' where code = 'good_place';
update public.categories set label = 'Quiet place',   label_fr = 'Endroit calme'        where code = 'crowd_calm';
