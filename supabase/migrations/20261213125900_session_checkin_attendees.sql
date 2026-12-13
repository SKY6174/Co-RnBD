-- Each program session can share one scan point across its entrance devices.
alter table app_private.checkin_points
  add column session_id uuid unique references public.program_sessions(id) on delete set null,
  add constraint checkin_points_session_kind check (session_id is null or kind = 'session');

create function public.checkin_point_save_for_session(
  p_year integer, p_id uuid, p_kind text, p_label text, p_active boolean,
  p_valid_from timestamptz, p_valid_until timestamptz, p_session_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  saved uuid;
  previous_session uuid;
begin
  if app_private.checkin_admin_role(p_year) is null then
    raise exception 'Check-in admin access required';
  end if;
  if p_session_id is not null and (p_kind <> 'session' or not exists (
    select 1 from public.program_sessions s where s.id = p_session_id and s.edition_year = p_year
  )) then raise exception 'Choose a program session in this edition'; end if;

  if p_id is not null then
    select p.session_id into previous_session from app_private.checkin_points p
    where p.id = p_id and p.edition_year = p_year for update;
    if found and previous_session is not null and previous_session is distinct from p_session_id then
      raise exception 'The program session of an existing point cannot be changed';
    end if;
  end if;
  saved := public.checkin_point_save(p_year, p_id, p_kind, p_label, p_active, p_valid_from, p_valid_until);
  if previous_session is null and p_session_id is not null then
    update app_private.checkin_points set session_id = p_session_id where id = saved;
  end if;
  return saved;
end;
$$;

create function public.checkin_session_summary(p_year integer)
returns table (point_id uuid, session_id uuid, label text, title text, room text,
  starts_at timestamptz, scanned integer, last_scan_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_year is distinct from app_private.current_edition_year()
    or app_private.staff_access_role(p_year) is null then
    raise exception 'Staff list access required';
  end if;
  return query
    with session_points as (
      select p.id, p.session_id, p.label, count(a.registration_id)::integer as total, max(a.scanned_at) as latest
      from app_private.checkin_points p
      left join app_private.checkin_scans a on a.point_id = p.id
      where p.edition_year = p_year and p.kind = 'session'
      group by p.id
    )
    select p.id, s.id, p.label, s.title, s.room, s.starts_at, coalesce(p.total, 0), p.latest
    from public.program_sessions s left join session_points p on p.session_id = s.id
    where s.edition_year = p_year and s.session_type <> 'break'
    union all
    select p.id, null::uuid, p.label, p.label, ''::text, null::timestamptz, p.total, p.latest
    from session_points p where p.session_id is null
    order by 6 nulls last, 4, 2, 1;
end;
$$;

create function public.checkin_session_attendees(p_year integer, p_point uuid)
returns table (registration_serial integer, full_name text, affiliation text, scanned_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if p_year is distinct from app_private.current_edition_year()
    or app_private.staff_access_role(p_year) is null then
    raise exception 'Staff list access required';
  end if;
  return query
    select r.registration_serial, pr.full_name, pr.affiliation, a.scanned_at
    from app_private.checkin_points p
    join app_private.checkin_scans a on a.point_id = p.id
    join public.attendee_registrations r on r.id = a.registration_id and r.edition_year = p.edition_year
    join public.profiles pr on pr.user_id = r.user_id
    where p.id = p_point and p.edition_year = p_year and p.kind = 'session'
    order by a.scanned_at desc, r.registration_serial;
  get diagnostics n = row_count;
  perform app_private.log_staff_access(p_year, 'session_attendance', n);
end;
$$;

create function public.checkin_chair_attendees(p_session uuid)
returns table (full_name text, affiliation text)
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not app_private.is_session_chair(p_session) then
    raise exception 'Assigned session chair required';
  end if;
  return query
    select pr.full_name, pr.affiliation
    from app_private.checkin_points p
    join app_private.checkin_scans a on a.point_id = p.id
    join public.attendee_registrations r on r.id = a.registration_id and r.edition_year = p.edition_year
    join public.profiles pr on pr.user_id = r.user_id
    where p.session_id = p_session and p.edition_year = app_private.current_edition_year()
    order by pr.full_name, pr.affiliation, r.registration_serial;
  get diagnostics n = row_count;
  insert into app_private.staff_access_log (user_id, actor_email, staff_role, edition_year, list_name, row_count)
  select u.id, coalesce(lower(u.email), ''), 'session_chair', app_private.current_edition_year(), 'session_attendance', n
  from auth.users u where u.id = (select auth.uid());
end;
$$;

revoke all on function public.checkin_point_save_for_session(integer, uuid, text, text, boolean, timestamptz, timestamptz, uuid),
  public.checkin_session_summary(integer), public.checkin_session_attendees(integer, uuid), public.checkin_chair_attendees(uuid)
  from public, anon, authenticated;
grant execute on function public.checkin_point_save_for_session(integer, uuid, text, text, boolean, timestamptz, timestamptz, uuid),
  public.checkin_session_summary(integer), public.checkin_session_attendees(integer, uuid), public.checkin_chair_attendees(uuid)
  to authenticated;

-- 2026 entrance stations designated by the conference organizer. Program publication is independent.
insert into app_private.checkin_points (edition_year, kind, label)
select e.year, 'session', v.label
from public.conference_editions e
cross join (values ('세션1'), ('세션2'), ('세션3'), ('세션4'), ('포스터'), ('만찬')) v(label)
where e.year = 2026 and e.status = 'current'
  and not exists (
    select 1 from app_private.checkin_points p
    where p.edition_year = e.year and p.kind = 'session'
      and regexp_replace(p.label, '[[:space:]]+', '', 'g') = v.label
  );

notify pgrst, 'reload schema';
