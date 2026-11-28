-- Vauban GO · 12: Safety = one direct feeling + the items noticed (2026-11-28).
-- Run it in Supabase -> SQL Editor. Safe to run again. It deletes nothing: stored reports are untouched.
-- Recreates public.submit_feedback (same signature, grants, security, rate limit, consent, area and comment rules as 01_schema.sql).
-- Only the Safety answers change:
--   NEW  {"feeling": 1|2|3, "notice": ["lighting", "crossing"], "modes": [...optional]}
--        feeling 1 unpleasant (red) / 2 neutral (yellow) / 3 pleasant (green) IS the score; notice = 1..8 different safety item codes,
--        the first one is stored as the category (top_category on the map).
--   OLD  {"problems": {"lighting": 2, ...}, "modes": [...]}  still accepted for app versions that are still open on phones.
-- The Crowd answers are unchanged (count 5 / 50 / 150 for the three levels Quiet, Moderate, Very busy; 20 and 100 are still accepted).

create or replace function public.submit_feedback(
  p_lat double precision, p_lon double precision,
  p_age_group text, p_feeling text default null, p_category text default null,
  p_source text default 'here_now',
  p_occurred_date date default null,          -- only for 'remembered'
  p_time_of_day text default null,            -- only for 'remembered'
  p_travel_mode text default null,
  p_avoids_place boolean default null,
  p_improvement text default null,
  p_accuracy_m real default null,
  p_consent_version text default null,         -- the app always sends the version of the consent text shown
  p_occurred_time time default null,           -- optional exact time (Paris), only for 'remembered'
  p_topic text default 'safety',               -- 'safety' or 'crowd'
  p_answers jsonb default null                 -- the answers to the questions of that topic (see below)
) returns uuid
language plpgsql security definer
set search_path = public, private, extensions
as $$
declare
  pt      geometry := st_setsrid(st_makepoint(p_lon, p_lat), 4326);
  uid     uuid := auth.uid();
  maxph   int  := (select value from private.settings where key = 'max_per_hour');
  maxpast int  := (select value from private.settings where key = 'max_past_days');
  occ     timestamptz;
  tod     text;
  hr      int;
  new_id  uuid;
  v_feeling  text := p_feeling;
  v_category text := p_category;
  v_score    int;
  v_avg      numeric;
  v_clean    jsonb;
  v_mode     text;
  r          record;
  n_prob     int;
begin
  if uid is null then raise exception 'Not signed in'; end if;

  if p_lat is null or p_lon is null or p_lat not between -90 and 90 or p_lon not between -180 and 180 then
    raise exception 'Invalid location';
  end if;

  if p_source is null or p_source not in ('here_now', 'remembered') then
    raise exception 'Invalid report type';
  end if;

  if p_topic is null or p_topic not in ('safety', 'crowd') then
    raise exception 'Invalid topic';
  end if;
  if p_answers is not null then
    -- ---------- new questionnaires: the server checks the answers and works out the circle colour itself
    if jsonb_typeof(p_answers) <> 'object' then raise exception 'Invalid answers'; end if;

    if p_topic = 'safety' then
      if p_answers ? 'feeling' then
        -- feeling: how the person feels here, 1 unpleasant (red) / 2 neutral (yellow) / 3 pleasant (green); it IS the score.
        -- notice: what they notice, 1..8 different safety item codes (the first one becomes the category)
        if coalesce(jsonb_typeof(p_answers->'feeling'), '') <> 'number' or (p_answers->>'feeling') !~ '^[1-3]$' then raise exception 'Invalid answers'; end if;
        if coalesce(jsonb_typeof(p_answers->'notice'), '') <> 'array' then raise exception 'Invalid answers'; end if;
        n_prob := jsonb_array_length(p_answers->'notice');
        if n_prob not between 1 and 8 then raise exception 'Invalid answers'; end if;
        if exists (select 1 from jsonb_array_elements(p_answers->'notice') m where jsonb_typeof(m) <> 'string') then raise exception 'Invalid answers'; end if;
        if (select count(distinct m #>> '{}') from jsonb_array_elements(p_answers->'notice') m) <> n_prob then raise exception 'Invalid answers'; end if;
        for r in select m #>> '{}' as code from jsonb_array_elements(p_answers->'notice') m loop
          if not exists (select 1 from public.categories c where c.code = r.code and c.topic = 'safety') then
            raise exception 'Invalid category for this topic';
          end if;
        end loop;
        v_score := (p_answers->>'feeling')::int;
        v_category := p_answers->'notice'->>0;
        v_clean := jsonb_build_object('feeling', v_score, 'notice', p_answers->'notice');
      else
        -- older app versions: problems {"lighting": 2, "crossing": 4}, each rated 1 (very unpleasant) .. 5 (very pleasant)
        if coalesce(jsonb_typeof(p_answers->'problems'), '') <> 'object' then raise exception 'Invalid answers'; end if;
        select count(*) into n_prob from jsonb_object_keys(p_answers->'problems');
        if n_prob not between 1 and 8 then raise exception 'Invalid answers'; end if;
        for r in select key, value from jsonb_each(p_answers->'problems') loop
          if not exists (select 1 from public.categories c where c.code = r.key and c.topic = 'safety') then
            raise exception 'Invalid category for this topic';
          end if;
          if jsonb_typeof(r.value) <> 'number' or (r.value::text) !~ '^[1-5]$' then raise exception 'Invalid rating'; end if;
        end loop;
        select avg((value #>> '{}')::numeric) into v_avg from jsonb_each(p_answers->'problems');
        v_score := case when v_avg < 2.5 then 1 when v_avg < 3.5 then 2 else 3 end;
        select key into v_category from jsonb_each(p_answers->'problems') order by (value #>> '{}')::int, key limit 1;
        v_clean := jsonb_build_object('problems', p_answers->'problems');
      end if;
      v_feeling := case v_score when 1 then 'unsafe' when 2 then 'hard' else 'good' end;
      if p_answers ? 'modes' and jsonb_typeof(p_answers->'modes') <> 'null' then
        if jsonb_typeof(p_answers->'modes') <> 'array' or jsonb_array_length(p_answers->'modes') > 6
           or exists (select 1 from jsonb_array_elements(p_answers->'modes') m
                      where jsonb_typeof(m) <> 'string' or (m #>> '{}') not in ('walk','bike','scooter','bus','metro','car')) then
          raise exception 'Invalid answers';
        end if;
        v_clean := v_clean || jsonb_build_object('modes', p_answers->'modes');
        v_mode := p_answers->'modes'->>0;
      end if;

    else
      -- crowd: people around (5/20/50/100/150), difficulty moving 1 (never) .. 5 (always), usual peak time, effects on movement
      if coalesce(jsonb_typeof(p_answers->'count'), '') <> 'number' or (p_answers->>'count') not in ('5','20','50','100','150') then raise exception 'Invalid answers'; end if;
      if p_answers ? 'difficulty' and jsonb_typeof(p_answers->'difficulty') <> 'null'
         and (jsonb_typeof(p_answers->'difficulty') <> 'number' or (p_answers->>'difficulty') !~ '^[1-5]$') then raise exception 'Invalid answers'; end if;
      v_score := case (p_answers->>'count')::int when 5 then 3 when 20 then 3 when 50 then 2 else 1 end;
      v_feeling := case v_score when 1 then 'crowded' when 2 then 'busy' else 'calm' end;
      v_category := 'crowd_general';
      v_clean := jsonb_build_object('count', p_answers->'count');
      if p_answers ? 'difficulty' and jsonb_typeof(p_answers->'difficulty') = 'number' then v_clean := v_clean || jsonb_build_object('difficulty', p_answers->'difficulty'); end if;
      if p_answers ? 'peak' and jsonb_typeof(p_answers->'peak') <> 'null' then
        if jsonb_typeof(p_answers->'peak') <> 'string' or (p_answers->>'peak') not in ('morning','afternoon','evening','night') then raise exception 'Invalid answers'; end if;
        v_clean := v_clean || jsonb_build_object('peak', p_answers->'peak');
      end if;
      if p_answers ? 'effects' and jsonb_typeof(p_answers->'effects') <> 'null' then
        if jsonb_typeof(p_answers->'effects') <> 'array' or jsonb_array_length(p_answers->'effects') > 6
           or exists (select 1 from jsonb_array_elements(p_answers->'effects') m
                      where jsonb_typeof(m) <> 'string' or (m #>> '{}') not in ('slow_down','change_route','avoid','switch_mode','on_road','no_effect')) then
          raise exception 'Invalid answers';
        end if;
        v_clean := v_clean || jsonb_build_object('effects', p_answers->'effects');
      end if;
    end if;

  else
    -- ---------- older single-answer form (kept so earlier versions of the app still work)
    if p_feeling is null or p_category is null then raise exception 'Invalid answers'; end if;
    if not ((p_topic = 'safety' and p_feeling in ('unsafe', 'hard', 'good'))
         or (p_topic = 'crowd'  and p_feeling in ('crowded', 'busy', 'calm'))) then
      raise exception 'Invalid feeling for this topic';
    end if;
    if not exists (select 1 from public.categories c where c.code = p_category and c.topic = p_topic) then
      raise exception 'Invalid category for this topic';
    end if;
    v_score := case p_feeling when 'unsafe' then 1 when 'crowded' then 1 when 'hard' then 2 when 'busy' then 2 else 3 end;
    v_mode := p_travel_mode;
  end if;

  if p_consent_version is null or char_length(p_consent_version) > 20 then
    raise exception 'Consent required';
  end if;

  if not exists (select 1 from private.study_area a where st_contains(a.geom, pt)) then
    raise exception 'This location is outside the Vauban area';
  end if;

  -- one request at a time per user, so parallel calls cannot slip past the limit
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));
  if (select count(*) from private.feedback
        where session_id = uid and created_at > now() - interval '1 hour') >= maxph then
    raise exception 'Too many reports, please try again later';
  end if;

  if p_source = 'here_now' then
    -- the time comes from the server clock, whatever the app sends
    occ := now();
    hr  := extract(hour from (now() at time zone 'Europe/Paris'))::int;
    tod := case when hr between 5 and 11 then 'morning'
                when hr between 12 and 17 then 'afternoon'
                when hr between 18 and 21 then 'evening'
                else 'night' end;
  else
    if p_occurred_date is null or (p_time_of_day is null and p_occurred_time is null) then
      raise exception 'Please say when this happened';
    end if;

    if p_occurred_time is not null then
      -- an exact time was given (Paris time): it wins over the time-of-day buttons
      occ := (p_occurred_date + p_occurred_time) at time zone 'Europe/Paris';
      hr  := extract(hour from p_occurred_time)::int;
      tod := case when hr between 5 and 11 then 'morning'
                  when hr between 12 and 17 then 'afternoon'
                  when hr between 18 and 21 then 'evening'
                  else 'night' end;
      if occ > now() then raise exception 'That time is in the future'; end if;
    else
      if p_time_of_day not in ('morning','afternoon','evening','night') then
        raise exception 'Invalid time of day';
      end if;
      -- people remember "yesterday evening", not minutes: use a representative hour (Paris time)
      occ := (p_occurred_date + make_time(case p_time_of_day
                when 'morning' then 8 when 'afternoon' then 14 when 'evening' then 19 else 23 end, 0, 0))
             at time zone 'Europe/Paris';
      if occ > now() then
        -- "this morning" at 06:30: the period has started, so it is not the future; store it as now
        if (p_occurred_date + make_time(case p_time_of_day
              when 'morning' then 5 when 'afternoon' then 12 when 'evening' then 18 else 22 end, 0, 0))
           at time zone 'Europe/Paris' <= now()
        then occ := now();
        else raise exception 'That time is in the future';
        end if;
      end if;
      tod := p_time_of_day;
    end if;

    if occ < now() - make_interval(days => maxpast) then raise exception 'That date is too long ago'; end if;
  end if;

  insert into private.feedback
    (geom, topic, age_group, feeling, score, category, answers, source, occurred_at, travel_mode, time_of_day,
     avoids_place, improvement, comment_status, accuracy_m, consent_version, session_id)
  values
    (pt, p_topic, p_age_group, v_feeling,
     v_score,
     v_category, v_clean, p_source, occ, case when p_answers is null then p_travel_mode else v_mode end, tod, p_avoids_place,
     nullif(trim(p_improvement), ''),
     case when (select value from private.settings where key = 'comments_auto_approve') = 1 then 'approved' else 'pending' end,
     case when p_source = 'here_now' and p_accuracy_m between 0 and 5000 then p_accuracy_m end,
     p_consent_version, uid)
  returning id into new_id;

  return new_id;
end $$;

revoke execute on function public.submit_feedback(double precision, double precision, text, text, text, text, date, text, text, boolean, text, real, text, time, text, jsonb) from public;
revoke execute on function public.submit_feedback(double precision, double precision, text, text, text, text, date, text, text, boolean, text, real, text, time, text, jsonb) from anon;
grant  execute on function public.submit_feedback(double precision, double precision, text, text, text, text, date, text, text, boolean, text, real, text, time, text, jsonb) to authenticated;  -- anonymous users use the "authenticated" role
