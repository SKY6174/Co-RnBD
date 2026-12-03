-- 개인별 참가 QR (operator request 2026-12-03).
--
-- * Each confirmed registration gets a personal pass: a random 24-hex token, opened and
--   downloaded by the attendee on 마이페이지 as a QR code.
-- * On site, the chair and the secretariat scan the attendee's QR with a scanner (USB/Bluetooth
--   keyboard-wedge reader or a phone camera) at a scan station (the former check-in points:
--   entrance / session / place). The first valid scan sets checked_in_at, which the attendance
--   certificate relies on; every scan station counts each person once for statistics.
-- * Attendee self check-in by scanning a printed venue QR is retired: execute on
--   public.attendee_check_in is revoked (the function and its guard exception stay so the change
--   can be rolled back by re-granting).
-- * The check-in update reuses the registration desk's narrow guard exception
--   (co_rnbd.registration_desk marker + chair/secretariat caller + confirmed, not checked in ->
--   checked in, nothing else changed). guard_attendee_registration and
--   revoke_changed_registration_documents are not redefined here.

create table app_private.attendee_passes (
  registration_id uuid primary key references public.attendee_registrations(id) on delete cascade,
  token text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 24)
    check (token ~ '^[0-9a-f]{24}$'),
  created_at timestamptz not null default now()
);
alter table app_private.attendee_passes enable row level security;
revoke all on app_private.attendee_passes from public, anon, authenticated;

-- Who scanned (staff account). Existing self check-in rows stay null.
alter table app_private.checkin_scans add column scanned_by uuid references auth.users(id) on delete set null;

-- The caller's own pass for the current edition. A token is issued only for a confirmed
-- registration; other states return the status without a token.
create function public.my_checkin_pass()
returns table (edition_year integer, registration_id uuid, registration_serial integer, status text,
  checked_in_at timestamptz, token text, full_name text)
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  reg public.attendee_registrations;
  t text;
begin
  if uid is null then raise exception 'Authentication required'; end if;
  select r.* into reg from public.attendee_registrations r
    join public.conference_editions e on e.year = r.edition_year and e.status = 'current'
    where r.user_id = uid;
  if not found then return; end if;
  if reg.status = 'confirmed' then
    insert into app_private.attendee_passes (registration_id) values (reg.id) on conflict do nothing;
    select p.token into t from app_private.attendee_passes p where p.registration_id = reg.id;
  end if;
  return query select reg.edition_year, reg.id, reg.registration_serial, reg.status, reg.checked_in_at, t,
    (select pr.full_name from public.profiles pr where pr.user_id = uid);
end; $$;
revoke all on function public.my_checkin_pass() from public, anon;
grant execute on function public.my_checkin_pass() to authenticated;

-- Staff scan of a personal QR at a scan station. Results:
--   checked_in  first scan anywhere: checked in now
--   counted     already checked in; first scan at this station, counted for statistics
--   repeat      already scanned at this station (nothing recorded)
--   not_confirmed / cancelled  registration not confirmed (nothing recorded)
--   invalid     unknown token or not the station's edition
--   inactive    station paused or outside its time window
create function public.checkin_scan(p_point uuid, p_token text)
returns table (result text, full_name text, affiliation text, category text,
  registration_id uuid, checked_in_at timestamptz, point_label text, scanned_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  pt app_private.checkin_points;
  reg public.attendee_registrations;
  prof public.profiles;
  prior timestamptz;
  ts timestamptz;
  role text;
begin
  select p.* into pt from app_private.checkin_points p
    join public.conference_editions e on e.year = p.edition_year and e.status = 'current'
    where p.id = p_point;
  if not found then raise exception 'Check-in point not found'; end if;
  role := app_private.checkin_admin_role(pt.edition_year);
  if role is null then raise exception 'Check-in admin access required'; end if;
  if not pt.active or (pt.valid_from is not null and now() < pt.valid_from)
    or (pt.valid_until is not null and now() >= pt.valid_until) then
    return query select 'inactive'::text, null::text, null::text, null::text, null::uuid,
      null::timestamptz, pt.label, null::timestamptz;
    return;
  end if;
  if p_token is null or lower(btrim(p_token)) !~ '^[0-9a-f]{24}$' then
    return query select 'invalid'::text, null::text, null::text, null::text, null::uuid,
      null::timestamptz, pt.label, null::timestamptz;
    return;
  end if;
  select r.* into reg from public.attendee_registrations r
    join app_private.attendee_passes a on a.registration_id = r.id
    where a.token = lower(btrim(p_token)) and r.edition_year = pt.edition_year
    for update of r;
  if not found then
    return query select 'invalid'::text, null::text, null::text, null::text, null::uuid,
      null::timestamptz, pt.label, null::timestamptz;
    return;
  end if;
  select pr.* into prof from public.profiles pr where pr.user_id = reg.user_id;
  if reg.status <> 'confirmed' then
    return query select case reg.status when 'cancelled' then 'cancelled' else 'not_confirmed' end,
      prof.full_name, prof.affiliation, reg.category, reg.id, reg.checked_in_at, pt.label,
      null::timestamptz;
    return;
  end if;
  select s.scanned_at into prior from app_private.checkin_scans s
    where s.point_id = pt.id and s.registration_id = reg.id;
  if found then
    return query select 'repeat'::text, prof.full_name, prof.affiliation, reg.category, reg.id,
      reg.checked_in_at, pt.label, prior;
    return;
  end if;
  if reg.checked_in_at is null then
    perform set_config('co_rnbd.registration_desk', reg.id::text, true);
    update public.attendee_registrations r set checked_in_at = now() where r.id = reg.id
      returning r.checked_in_at into ts;
    perform set_config('co_rnbd.registration_desk', '', true);
    insert into app_private.registration_desk_actions (registration_id, action, actor_id, actor_role)
      values (reg.id, 'checkin', uid, role);
    insert into app_private.checkin_scans (point_id, registration_id, checked_in, scanned_by)
      values (pt.id, reg.id, true, uid);
    return query select 'checked_in'::text, prof.full_name, prof.affiliation, reg.category, reg.id,
      ts, pt.label, ts;
    return;
  end if;
  insert into app_private.checkin_scans (point_id, registration_id, scanned_by)
    values (pt.id, reg.id, uid) returning checkin_scans.scanned_at into ts;
  return query select 'counted'::text, prof.full_name, prof.affiliation, reg.category, reg.id,
    reg.checked_in_at, pt.label, ts;
end; $$;
revoke all on function public.checkin_scan(uuid, text) from public, anon;
grant execute on function public.checkin_scan(uuid, text) to authenticated;

-- Retire attendee self check-in by venue QR.
revoke execute on function public.attendee_check_in(text) from authenticated;

notify pgrst, 'reload schema';
