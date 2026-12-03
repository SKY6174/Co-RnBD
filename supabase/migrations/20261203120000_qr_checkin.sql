-- 현장 QR 체크인 (operator request 2026-12-03).
--
-- * Attendees check themselves in by scanning a venue QR code with their phone while logged in.
--   One scan is enough: the first valid scan of any QR (entrance, session or place) sets
--   attendee_registrations.checked_in_at; later scans only add statistics.
-- * Only confirmed registrations can check in. 확인 대기 and cancelled registrations are refused
--   with a message, so the chair's confirmation and the attendance-certificate rule stay intact.
-- * QR points (entrance / session / place) are created, edited, paused and counted by the chair
--   and the secretariat only (현재 송경영 위원장과 사무국). Statistics are aggregate counts.
-- * A scan row records which QR point a registration scanned and when (one row per point and
--   registration). It is deleted with the registration (post-event purge cascades).
-- * The chair-only check-in rule in guard_attendee_registration gets one narrow exception: the
--   update made inside public.attendee_check_in for the caller's own confirmed registration,
--   setting checked_in_at once and changing nothing else.

create table app_private.checkin_points (
  id uuid primary key default gen_random_uuid(),
  edition_year integer not null references public.conference_editions(year),
  kind text not null check (kind in ('entrance', 'session', 'place')),
  label text not null check (btrim(label) <> '' and char_length(label) <= 80),
  code text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 24)
    check (code ~ '^[0-9a-f]{24}$'),
  active boolean not null default true,
  valid_from timestamptz,
  valid_until timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (valid_from is null or valid_until is null or valid_from < valid_until)
);
create index checkin_points_year_idx on app_private.checkin_points(edition_year, created_at);
alter table app_private.checkin_points enable row level security;
revoke all on app_private.checkin_points from public, anon, authenticated;

create table app_private.checkin_scans (
  point_id uuid not null references app_private.checkin_points(id) on delete cascade,
  registration_id uuid not null references public.attendee_registrations(id) on delete cascade,
  scanned_at timestamptz not null default now(),
  checked_in boolean not null default false,
  primary key (point_id, registration_id)
);
create index checkin_scans_registration_idx on app_private.checkin_scans(registration_id);
alter table app_private.checkin_scans enable row level security;
revoke all on app_private.checkin_scans from public, anon, authenticated;

-- QR administration: the chair and the secretariat of the edition.
create function app_private.checkin_admin_role(p_year integer) returns text
language sql stable security definer set search_path = '' as $$
  select r from (select app_private.committee_access_role(p_year) as r) x where r in ('chair', 'secretariat');
$$;
revoke all on function app_private.checkin_admin_role(integer) from public, anon, authenticated;

-- Guard: unchanged except the QR self check-in exception before the non-chair rules.
create or replace function app_private.guard_attendee_registration()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare is_chair_user boolean := app_private.is_chair();
declare window_open boolean;
declare presenter_open boolean;
declare event_start date;
declare event_end date;
begin
  if tg_op = 'UPDATE' and (
    new.id <> old.id or new.user_id <> old.user_id or new.edition_year <> old.edition_year
    or new.created_at is distinct from old.created_at
  ) then raise exception 'Registration owner and conference cannot be changed'; end if;
  select s.registration_open and now() <= s.registration_deadline,
    case when s.final_deadline is null then s.registration_open and now() <= s.registration_deadline
      else now() <= s.final_deadline end,
    e.start_date, e.end_date
    into window_open, presenter_open, event_start, event_end
    from public.conference_settings s join public.conference_editions e on e.year = s.edition_year
    where s.edition_year = new.edition_year and e.status = 'current';
  if event_start is null or event_end is null or exists (
    select 1 from unnest(new.attendance_days) day where day < event_start or day > event_end
  ) or (select count(distinct day) from unnest(new.attendance_days) day) <> cardinality(new.attendance_days)
  then raise exception 'Attendance days must be unique dates within the conference'; end if;
  if new.category = 'presenter' and not is_chair_user
    and not app_private.is_presenter_eligible(new.user_id, new.edition_year) then
    raise exception 'Presenter registration requires an accepted paper';
  end if;
  -- QR self check-in: only the update made by public.attendee_check_in for this registration.
  if tg_op = 'UPDATE' and not is_chair_user
    and current_setting('co_rnbd.qr_checkin', true) = new.id::text
    and new.user_id = (select auth.uid())
    and old.status = 'confirmed' and new.status = 'confirmed'
    and old.checked_in_at is null and new.checked_in_at is not null
    and new.category is not distinct from old.category
    and new.attendance_days is not distinct from old.attendance_days
  then
    new.updated_at := now();
    return new;
  end if;
  -- Presenters register until the final paper and presenter registration deadline.
  if new.category = 'presenter' then window_open := presenter_open; end if;
  if not is_chair_user then
    if new.user_id <> (select auth.uid()) then raise exception 'Registration owner must be the current user'; end if;
    if tg_op = 'INSERT' then
      if not coalesce(window_open, false) then raise exception 'Registration is closed'; end if;
      if new.status <> 'applied' or new.checked_in_at is not null then raise exception 'Only the chair may confirm or check in'; end if;
    else
      if new.checked_in_at is distinct from old.checked_in_at or new.status = 'confirmed'
        or (old.status = 'confirmed' and new.status <> 'cancelled') then
        raise exception 'Only the chair may confirm or check in';
      end if;
      if new.status = 'cancelled' and old.status <> 'cancelled' then
        if new.category is distinct from old.category or new.attendance_days is distinct from old.attendance_days
        then raise exception 'Cancel without changing registration details'; end if;
      elsif not coalesce(window_open, false) then raise exception 'Registration is closed'; end if;
    end if;
    if new.status = 'applied' and not exists (
      select 1 from public.profiles where user_id = new.user_id
        and btrim(full_name) <> '' and btrim(affiliation) <> ''
    ) then raise exception 'Name and affiliation are required'; end if;
  end if;
  new.updated_at := now();
  return new;
end;
$function$;
revoke all on function app_private.guard_attendee_registration() from public, anon, authenticated;

-- Attendee scan. Results: checked_in (this scan checked the person in), already (checked in
-- earlier; scan counted for statistics), not_confirmed, cancelled, no_registration, inactive,
-- invalid.
create function public.attendee_check_in(p_code text)
returns table (result text, point_label text, point_kind text, checked_in_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  pt app_private.checkin_points;
  reg public.attendee_registrations;
  ts timestamptz;
begin
  if uid is null then raise exception 'Authentication required'; end if;
  if p_code is null or lower(btrim(p_code)) !~ '^[0-9a-f]{24}$' then
    return query select 'invalid'::text, null::text, null::text, null::timestamptz; return;
  end if;
  select p.* into pt from app_private.checkin_points p
    join public.conference_editions e on e.year = p.edition_year and e.status = 'current'
    where p.code = lower(btrim(p_code));
  if not found then
    return query select 'invalid'::text, null::text, null::text, null::timestamptz; return;
  end if;
  if not pt.active or (pt.valid_from is not null and now() < pt.valid_from)
    or (pt.valid_until is not null and now() >= pt.valid_until) then
    return query select 'inactive'::text, pt.label, pt.kind, null::timestamptz; return;
  end if;
  select r.* into reg from public.attendee_registrations r
    where r.user_id = uid and r.edition_year = pt.edition_year for update;
  if not found then
    return query select 'no_registration'::text, pt.label, pt.kind, null::timestamptz; return;
  end if;
  if reg.status <> 'confirmed' then
    return query select case reg.status when 'cancelled' then 'cancelled' else 'not_confirmed' end,
      pt.label, pt.kind, null::timestamptz;
    return;
  end if;
  if reg.checked_in_at is null then
    perform set_config('co_rnbd.qr_checkin', reg.id::text, true);
    update public.attendee_registrations r set checked_in_at = now() where r.id = reg.id
      returning r.checked_in_at into ts;
    perform set_config('co_rnbd.qr_checkin', '', true);
    insert into app_private.checkin_scans (point_id, registration_id, checked_in)
      values (pt.id, reg.id, true) on conflict do nothing;
    return query select 'checked_in'::text, pt.label, pt.kind, ts;
    return;
  end if;
  insert into app_private.checkin_scans (point_id, registration_id) values (pt.id, reg.id)
    on conflict do nothing;
  return query select 'already'::text, pt.label, pt.kind, reg.checked_in_at;
end; $$;
revoke all on function public.attendee_check_in(text) from public, anon;
grant execute on function public.attendee_check_in(text) to authenticated;

-- QR points with aggregate counts (no names).
create function public.checkin_points_list(p_year integer)
returns table (id uuid, kind text, label text, code text, active boolean, valid_from timestamptz,
  valid_until timestamptz, created_at timestamptz, scanned integer, checked_in integer,
  last_scan_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if app_private.checkin_admin_role(p_year) is null then raise exception 'Check-in admin access required'; end if;
  return query
    select p.id, p.kind, p.label, p.code, p.active, p.valid_from, p.valid_until, p.created_at,
      count(s.registration_id)::integer, count(s.registration_id) filter (where s.checked_in)::integer,
      max(s.scanned_at)
    from app_private.checkin_points p
    left join app_private.checkin_scans s on s.point_id = p.id
    where p.edition_year = p_year
    group by p.id
    order by case p.kind when 'entrance' then 0 when 'session' then 1 else 2 end, p.created_at;
end; $$;
revoke all on function public.checkin_points_list(integer) from public, anon;
grant execute on function public.checkin_points_list(integer) to authenticated;

create function public.checkin_summary(p_year integer)
returns table (confirmed integer, checked_in integer, qr_checked_in integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  if app_private.checkin_admin_role(p_year) is null then raise exception 'Check-in admin access required'; end if;
  return query
    select count(*) filter (where r.status = 'confirmed')::integer,
      count(r.checked_in_at)::integer,
      (select count(*)::integer from app_private.checkin_scans s
        join app_private.checkin_points p on p.id = s.point_id
        where p.edition_year = p_year and s.checked_in)
    from public.attendee_registrations r where r.edition_year = p_year;
end; $$;
revoke all on function public.checkin_summary(integer) from public, anon;
grant execute on function public.checkin_summary(integer) to authenticated;

-- Create (p_id null) or update a QR point. The code never changes.
create function public.checkin_point_save(p_year integer, p_id uuid, p_kind text, p_label text,
  p_active boolean, p_valid_from timestamptz default null, p_valid_until timestamptz default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare saved uuid;
begin
  if app_private.checkin_admin_role(p_year) is null then raise exception 'Check-in admin access required'; end if;
  if not exists (select 1 from public.conference_editions where year = p_year and status = 'current') then
    raise exception 'Only the current edition can be changed';
  end if;
  if p_id is null then
    insert into app_private.checkin_points (edition_year, kind, label, active, valid_from, valid_until, created_by)
      values (p_year, p_kind, btrim(p_label), coalesce(p_active, true), p_valid_from, p_valid_until, (select auth.uid()))
      returning id into saved;
  else
    update app_private.checkin_points set kind = p_kind, label = btrim(p_label),
      active = coalesce(p_active, active), valid_from = p_valid_from, valid_until = p_valid_until,
      updated_at = now()
      where id = p_id and edition_year = p_year
      returning id into saved;
    if saved is null then raise exception 'Check-in point not found'; end if;
  end if;
  return saved;
end; $$;
revoke all on function public.checkin_point_save(integer, uuid, text, text, boolean, timestamptz, timestamptz) from public, anon;
grant execute on function public.checkin_point_save(integer, uuid, text, text, boolean, timestamptz, timestamptz) to authenticated;

-- Delete only an unused QR point (a mistaken entry); used points are paused instead.
create function public.checkin_point_delete(p_year integer, p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app_private.checkin_admin_role(p_year) is null then raise exception 'Check-in admin access required'; end if;
  if exists (select 1 from app_private.checkin_scans where point_id = p_id) then
    raise exception 'Check-in point has scans';
  end if;
  delete from app_private.checkin_points where id = p_id and edition_year = p_year;
  if not found then raise exception 'Check-in point not found'; end if;
end; $$;
revoke all on function public.checkin_point_delete(integer, uuid) from public, anon;
grant execute on function public.checkin_point_delete(integer, uuid) to authenticated;

notify pgrst, 'reload schema';
