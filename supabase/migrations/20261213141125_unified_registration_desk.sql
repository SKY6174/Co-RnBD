-- Use the existing private desk gate for both legacy RPCs and the inline controls.
create or replace function app_private.registration_desk_role(p_year integer) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.staff_roles s
      where s.user_id = auth.uid() and s.role = 'chair' and s.is_super_admin) then 'chair'
    when app_private.committee_access_role(p_year) = 'secretariat' then 'secretariat'
  end
  from public.conference_editions e where e.year = p_year and e.status = 'current';
$$;
revoke all on function app_private.registration_desk_role(integer) from public, anon, authenticated, service_role;

-- The old operations page used direct UPDATE. Ordinary chairs must not be able
-- to bypass the desk RPC, even when the registration is their own.
-- Keep self-service edits/cancellation and the existing super-admin correction path.
alter policy registrations_update on public.attendee_registrations
  using (
    (user_id = (select auth.uid()) and checked_in_at is null)
    or exists (select 1 from public.staff_roles s
      where s.user_id = (select auth.uid()) and s.role = 'chair' and s.is_super_admin)
  )
  with check (
    (user_id = (select auth.uid()) and status in ('applied','cancelled') and checked_in_at is null)
    or exists (select 1 from public.staff_roles s
      where s.user_id = (select auth.uid()) and s.role = 'chair' and s.is_super_admin)
  );

-- A trailing nullable field requires recreating the function. Keep the old
-- projection and log one read per call, without a second roster fetch.
drop function public.staff_list_registrations(integer);
create function public.staff_list_registrations(p_year integer)
returns table (
  registration_no text, full_name text, affiliation text, department text, position_title text,
  email text, category text, attendance_days date[], status text, confirmed boolean,
  checked_in_at timestamptz, applied_at timestamptz, payment_status text, fee_amount integer,
  payment_method text, paid_at timestamptz, registration_serial text, desk jsonb
)
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
  can_process boolean := app_private.registration_desk_role(p_year) is not null;
begin
  if app_private.staff_access_role(p_year) is null then raise exception 'Staff list access required'; end if;
  return query
    select upper(left(r.id::text, 8)), p.full_name, p.affiliation, p.department, p.position_title, p.email,
      r.category, r.attendance_days, r.status, r.status = 'confirmed', r.checked_in_at, r.created_at,
      coalesce(b.status, 'unpaid'), b.amount, b.payment_method, b.paid_at,
      lpad(r.registration_serial::text, greatest(3, length(r.registration_serial::text)), '0'),
      case when can_process then jsonb_build_object(
        'id', r.id, 'action', a.action, 'at', a.acted_at, 'by', nullif(btrim(ap.full_name), '')
      ) end
    from public.attendee_registrations r
    join public.profiles p on p.user_id = r.user_id
    left join public.registration_billing b on b.registration_id = r.id
    left join lateral (
      select x.action, x.acted_at, x.actor_id from app_private.registration_desk_actions x
      where can_process and x.registration_id = r.id order by x.acted_at desc, x.id desc limit 1
    ) a on true
    left join public.profiles ap on ap.user_id = a.actor_id
    where r.edition_year = p_year
    order by r.created_at, r.id;
  get diagnostics n = row_count;
  perform app_private.log_staff_access(p_year, 'registrations', n);
end; $$;
revoke all on function public.staff_list_registrations(integer) from public, anon, service_role;
grant execute on function public.staff_list_registrations(integer) to authenticated;

-- Member signup status is a read-only committee list. It grants no desk rights.
create or replace function app_private.member_list_role(p_year integer) returns text
language sql stable security definer set search_path = '' as $$
  select app_private.staff_access_role(p_year)
  where p_year = app_private.current_edition_year();
$$;
revoke all on function app_private.member_list_role(integer) from public, anon, authenticated, service_role;

-- Keep session chairs outside staff_access_role. They can read only their own
-- current assignments and the corresponding counts, never the full staff lists.
create function public.staff_my_sessions(p_year integer)
returns table (
  session_id uuid, session_title text, session_type text, starts_at timestamptz,
  ends_at timestamptz, room text, is_published boolean, chair_name text,
  chair_affiliation text, presentations integer, report_submitted_at timestamptz,
  connected boolean, scanned integer
)
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if p_year is distinct from app_private.current_edition_year() or auth.uid() is null then
    raise exception 'Assigned session chair required';
  end if;
  return query
    select s.id, s.title, s.session_type, s.starts_at, s.ends_at, s.room, s.is_published,
      pr.full_name, pr.affiliation,
      (select count(*)::integer from public.session_presentations sp where sp.session_id = s.id),
      c.report_submitted_at, p.id is not null,
      (select count(*)::integer from app_private.checkin_scans a where a.point_id = p.id)
    from public.session_chairs c
    join public.program_sessions s on s.id = c.session_id
    join public.profiles pr on pr.user_id = c.user_id
    left join app_private.checkin_points p on p.session_id = s.id and p.edition_year = s.edition_year
    where c.user_id = (select auth.uid()) and s.edition_year = p_year
    order by s.starts_at nulls last, s.title, s.id;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Assigned session chair required'; end if;
  insert into app_private.staff_access_log (user_id, actor_email, staff_role, edition_year, list_name, row_count)
    select u.id, coalesce(lower(u.email), ''), 'session_chair', p_year, 'session_chairs', n
    from auth.users u where u.id = (select auth.uid());
end; $$;
revoke all on function public.staff_my_sessions(integer) from public, anon, service_role;
grant execute on function public.staff_my_sessions(integer) to authenticated;
notify pgrst, 'reload schema';
