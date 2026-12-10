-- Vauban GO · 14: admin tools = delete single reports + "blocked areas" (places where nobody can report).
-- Run this whole file in Supabase -> SQL Editor. It is safe to run again. It changes no existing function (submit_feedback,
-- submit_obstacle, get_hotspots, get_obstacles stay as they are); blocking is done by a trigger on the two report tables.
--
-- BEFORE YOU RUN IT:
--  1) Create the admin account: Supabase -> Authentication -> Users -> Add user (email + password, tick "Auto confirm").
--     It must be a normal account, NOT an anonymous one (anonymous visitors are never admins).
--  2) Replace YOUR_ADMIN_EMAIL@example.com below with that email (Alfred does this, then runs the file).
--     If you run the file first and the email is wrong, nothing breaks: just fix the email and run it again.
-- Open the admin view in the app: type /adminview in the search box and press Enter.

create extension if not exists postgis with schema extensions;
create schema if not exists private;

-- ------------------------------------------------------------------ admins
create table if not exists private.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table private.admins enable row level security;          -- no policy: only the functions below read it

-- >>> ALFRED: replace the placeholder email with the admin's real email, then run the file <<<
insert into private.admins (user_id)
select id from auth.users where email = 'YOUR_ADMIN_EMAIL@example.com'
on conflict do nothing;

-- an anonymous visitor is also "authenticated", so being signed in never means admin: the user must be in the table AND not anonymous
create or replace function private.is_admin()
returns boolean
language sql stable security definer
set search_path = public, private
as $$
  select auth.uid() is not null
     and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
     and exists (select 1 from private.admins a where a.user_id = auth.uid());
$$;

-- ----------------------------------------------------------- blocked areas
-- Stored like the study area (private.study_area): a PostGIS MultiPolygon in EPSG:4326.
create table if not exists private.blocked_areas (
  id         bigserial primary key,
  label      text not null default '' check (char_length(label) <= 120),
  polygon    extensions.geometry(MultiPolygon, 4326) not null,
  created_at timestamptz not null default now()
);
create index if not exists blocked_areas_gix on private.blocked_areas using gist (polygon);
alter table private.blocked_areas enable row level security;   -- no policy: only the functions below read it

revoke all on private.admins, private.blocked_areas from public, anon, authenticated;
revoke all on sequence private.blocked_areas_id_seq from public, anon, authenticated;

-- Public: the app downloads the polygons (no labels) to refuse a report before sending it. The map never draws them.
create or replace function public.get_blocked_areas()
returns json
language sql stable security definer
set search_path = public, private, extensions
as $$
  select coalesce(json_agg(json_build_object(
           'id', b.id,
           'polygon', st_asgeojson(b.polygon)::json) order by b.id), '[]'::json)
  from private.blocked_areas b;
$$;
revoke execute on function public.get_blocked_areas() from public;
grant  execute on function public.get_blocked_areas() to anon, authenticated;

-- ------------------------------------------- the real check: a trigger on inserts
-- Works for submit_feedback and submit_obstacle (whatever their current body is). The app shows err.blocked for this message.
create or replace function private.reject_blocked_insert()
returns trigger
language plpgsql security definer
set search_path = public, private, extensions
as $$
begin
  if exists (select 1 from private.blocked_areas b where st_intersects(b.polygon, new.geom)) then
    raise exception 'This place is in a blocked area';
  end if;
  return new;
end $$;

drop trigger if exists feedback_not_blocked on private.feedback;
create trigger feedback_not_blocked before insert on private.feedback
  for each row execute function private.reject_blocked_insert();

drop trigger if exists obstacles_not_blocked on private.obstacles;
create trigger obstacles_not_blocked before insert on private.obstacles
  for each row execute function private.reject_blocked_insert();

-- ------------------------------------------------------------ admin functions
-- Hotspots and obstacles are computed live from the tables (01/07/08/09/13), there is no cached table or materialized view,
-- so deleting a row needs no refresh step.

-- every individual report (feedback + obstacles), newest first
create or replace function public.admin_list_reports()
returns json
language plpgsql stable security definer
set search_path = public, private, extensions
as $$
declare res json;
begin
  if not private.is_admin() then raise exception 'not admin'; end if;
  select coalesce(json_agg(r order by r.created_at desc), '[]'::json) into res
  from (
    (select 'feedback'::text as kind, f.id::text as id,
            st_x(f.geom) as lng, st_y(f.geom) as lat,
            f.topic, f.category, f.score::int as score, null::text as emoji,
            f.improvement as comment, f.comment_status as status, f.is_demo,
            f.occurred_at, f.created_at
       from private.feedback f order by f.created_at desc limit 3000)
    union all
    (select 'obstacle', o.id::text,
            st_x(o.geom), st_y(o.geom),
            null, null, null, o.emoji,
            null, o.status, o.is_demo,
            o.occurred_at, o.created_at
       from private.obstacles o order by o.created_at desc limit 3000)
  ) r;
  return res;
end $$;

create or replace function public.admin_delete_report(p_kind text, p_id uuid)
returns boolean
language plpgsql security definer
set search_path = public, private, extensions
as $$
declare n int;
begin
  if not private.is_admin() then raise exception 'not admin'; end if;
  if p_kind = 'feedback' then
    delete from private.feedback where id = p_id;
  elsif p_kind = 'obstacle' then
    delete from private.obstacles where id = p_id;
  else
    raise exception 'Invalid kind';
  end if;
  get diagnostics n = row_count;
  return n > 0;
end $$;

create or replace function public.admin_list_blocked_areas()
returns json
language plpgsql stable security definer
set search_path = public, private, extensions
as $$
begin
  if not private.is_admin() then raise exception 'not admin'; end if;
  return (select coalesce(json_agg(json_build_object(
            'id', b.id, 'label', b.label, 'created_at', b.created_at,
            'polygon', st_asgeojson(b.polygon)::json) order by b.id), '[]'::json)
          from private.blocked_areas b);
end $$;

-- p_geojson: a GeoJSON Polygon or MultiPolygon (longitude, latitude). Returns {id, deleted}.
create or replace function public.admin_add_blocked_area(p_geojson jsonb, p_label text default '', p_delete_inside boolean default true)
returns json
language plpgsql security definer
set search_path = public, private, extensions
as $$
declare
  g      geometry;
  new_id bigint;
  n1 int := 0;
  n2 int := 0;
begin
  if not private.is_admin() then raise exception 'not admin'; end if;
  if p_geojson is null or coalesce(p_geojson ->> 'type', '') not in ('Polygon', 'MultiPolygon') then
    raise exception 'Invalid area';
  end if;
  g := st_setsrid(st_geomfromgeojson(p_geojson::text), 4326);
  if not st_isvalid(g) then g := st_makevalid(g); end if;
  g := st_multi(st_collectionextract(g, 3));                      -- keep only the polygon parts
  if g is null or st_isempty(g) then raise exception 'Invalid area'; end if;

  insert into private.blocked_areas (label, polygon)
  values (left(coalesce(trim(p_label), ''), 120), g)
  returning id into new_id;

  if coalesce(p_delete_inside, true) then
    delete from private.feedback  f where st_intersects(g, f.geom);  get diagnostics n1 = row_count;
    delete from private.obstacles o where st_intersects(g, o.geom);  get diagnostics n2 = row_count;
  end if;
  return json_build_object('id', new_id, 'deleted', n1 + n2);
end $$;

create or replace function public.admin_delete_blocked_area(p_id bigint)
returns boolean
language plpgsql security definer
set search_path = public, private, extensions
as $$
declare n int;
begin
  if not private.is_admin() then raise exception 'not admin'; end if;
  delete from private.blocked_areas where id = p_id;
  get diagnostics n = row_count;
  return n > 0;
end $$;

-- ------------------------------------------------------------------ grants
revoke execute on function public.admin_list_reports()                          from public, anon;
revoke execute on function public.admin_delete_report(text, uuid)               from public, anon;
revoke execute on function public.admin_list_blocked_areas()                    from public, anon;
revoke execute on function public.admin_add_blocked_area(jsonb, text, boolean)  from public, anon;
revoke execute on function public.admin_delete_blocked_area(bigint)             from public, anon;
grant  execute on function public.admin_list_reports()                          to authenticated;
grant  execute on function public.admin_delete_report(text, uuid)               to authenticated;
grant  execute on function public.admin_list_blocked_areas()                    to authenticated;
grant  execute on function public.admin_add_blocked_area(jsonb, text, boolean)  to authenticated;
grant  execute on function public.admin_delete_blocked_area(bigint)             to authenticated;
-- (anonymous visitors have the authenticated role too, but every admin function raises 'not admin' for them)
