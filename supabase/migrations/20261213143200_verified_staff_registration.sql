-- Annual appointments identify people, never the profile's editable display name.
-- Keep private roster data out of source control. A second admin login is not an appointment.
create function app_private.registration_appointment(p_user uuid, p_year integer) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when c.staff_role in ('co_chair','program_chair','organizing_chair','program_member','organizing_member')
      then c.staff_role
    when exists (select 1 from public.staff_roles a where a.user_id=u.id and a.role='chair' and not a.is_super_admin)
      then 'chair'
    when c.staff_role='secretariat' then 'secretariat'
    when exists (select 1 from public.session_chairs sc join public.program_sessions ps on ps.id=sc.session_id
      where sc.user_id=u.id and ps.edition_year=p_year) then 'session_chair'
  end
  from auth.users u
  left join app_private.conference_staff c on c.user_id=u.id and c.edition_year=p_year
    and c.revoked_at is null and c.expires_at>now()
  where u.id=p_user and u.email_confirmed_at is not null and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=now())
    and p_year=app_private.current_edition_year();
$$;

-- Preserve the difference between a desk decision and a staff application.
alter table public.attendee_registrations add column staff_registered boolean not null default false;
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
  if tg_op='UPDATE' and new.staff_registered is distinct from old.staff_registered then
    raise exception 'Registration origin cannot change';
  end if;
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
  -- An internal staff application can precede profile completion and the public window.
  if tg_op='INSERT' and new.staff_registered then
    if current_setting('co_rnbd.staff_application',true) is distinct from new.id::text
      or new.status<>'applied' or new.category<>'other' or new.checked_in_at is not null
      or coalesce(app_private.registration_appointment(new.user_id,new.edition_year),'') in ('','session_chair')
    then raise exception 'Invalid staff application'; end if;
    new.updated_at:=now();
    return new;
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
  -- Registration desk: only the update made by public.registration_desk_update for this
  -- registration, by the chair or the secretariat, with one of its three transitions.
  if tg_op = 'UPDATE' and not is_chair_user
    and current_setting('co_rnbd.registration_desk', true) = new.id::text
    and app_private.registration_desk_role(new.edition_year) is not null
    and new.category is not distinct from old.category
    and new.attendance_days is not distinct from old.attendance_days
    and (
      (old.status = 'applied' and new.status = 'confirmed' and new.checked_in_at is not distinct from old.checked_in_at)
      or (old.status = 'confirmed' and new.status = 'confirmed' and old.checked_in_at is null and new.checked_in_at is not null)
      or (old.status in ('applied', 'confirmed') and new.status = 'cancelled' and old.checked_in_at is null and new.checked_in_at is null)
    )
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

-- Silent initial enrolment only. Later confirmations/cancellations use the existing mail rules.
drop trigger enqueue_registration_email on public.attendee_registrations;
create trigger enqueue_registration_email after insert on public.attendee_registrations
  for each row when (not new.staff_registered) execute function app_private.enqueue_registration_email();
create trigger enqueue_registration_status_email after update of status on public.attendee_registrations
  for each row execute function app_private.enqueue_registration_email();

-- A system waiver has no human payment verifier. The amount/method/date constraints still apply.
alter table public.registration_billing alter column updated_by drop not null,
  add constraint billing_actor_or_system_waiver check (updated_by is not null or status='waived');

create or replace function app_private.guard_document_billing() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.attendee_registrations;
begin
  if tg_op='UPDATE' and new.registration_id<>old.registration_id then raise exception 'Registration cannot change'; end if;
  select * into r from public.attendee_registrations where id=new.registration_id for no key update;
  if not found then raise exception 'Registration not found'; end if;
  if new.status='waived' and current_setting('co_rnbd.staff_waiver',true)=new.registration_id::text
    and (tg_op='INSERT' or old.status='unpaid') and r.status<>'cancelled' then
    new.updated_by:=null;
  else
    if auth.uid() is null or not app_private.is_chair() then raise exception 'Chair permission required'; end if;
    new.updated_by:=auth.uid();
  end if;
  if new.paid_at>now() then raise exception 'Payment date cannot be in the future'; end if;
  new.updated_at:=now();
  return new;
end; $$;

-- The automatic path checks for issued financial documents under the registration lock.
-- Every manual correction still uses the original revocation and actor checks.
drop trigger revoke_billing_documents on public.registration_billing;
create trigger revoke_billing_documents after update on public.registration_billing
  for each row when (new.updated_by is not null) execute function app_private.revoke_changed_registration_documents();

create function app_private.sync_staff_registration(p_user uuid, p_year integer, p_enrol boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  appointment text := app_private.registration_appointment(p_user, p_year);
  reg public.attendee_registrations;
  next_id uuid;
  first_day date;
  last_day date;
begin
  if appointment is null then return; end if;
  if p_enrol and appointment <> 'session_chair' then
    select start_date,end_date into first_day,last_day from public.conference_editions
      where year=p_year and status='current';
    if first_day is null or last_day is null or last_day-first_day not between 0 and 6
      or now() >= ((last_day+1)::timestamp at time zone 'Asia/Seoul')
      or not exists(select 1 from public.profiles where user_id=p_user)
    then return; end if;
    -- Take the same edition lock before checking for an existing or cancelled application.
    perform pg_advisory_xact_lock(hashtext('attendee_registration_serial'),p_year);
    if not exists(select 1 from public.attendee_registrations where user_id=p_user and edition_year=p_year) then
      next_id:=gen_random_uuid();
      perform set_config('co_rnbd.staff_application',next_id::text,true);
      insert into public.attendee_registrations(id,user_id,edition_year,category,attendance_days,status,staff_registered)
        values(next_id,p_user,p_year,'other',array(select first_day+d from generate_series(0,last_day-first_day) d),
          'applied',true)
        on conflict (edition_year,user_id) do nothing;
      perform set_config('co_rnbd.staff_application','',true);
      -- AFTER INSERT handles the waiver.
      if exists(select 1 from public.attendee_registrations where id=next_id) then return; end if;
    end if;
  end if;

  -- Secretariat registration alone is not a waiver. An actual session assignment is.
  if appointment='secretariat' and not exists(
    select 1 from public.session_chairs sc join public.program_sessions ps on ps.id=sc.session_id
    where sc.user_id=p_user and ps.edition_year=p_year
  ) then return; end if;
  select * into reg from public.attendee_registrations
    where user_id=p_user and edition_year=p_year and status<>'cancelled' for no key update;
  if not found or exists (select 1 from public.registration_billing
      where registration_id=reg.id and status<>'unpaid')
    or exists (select 1 from public.registration_documents
      where registration_id=reg.id and state='issued' and kind in ('receipt','statement'))
  then return; end if;
  perform set_config('co_rnbd.staff_waiver',reg.id::text,true);
  insert into public.registration_billing(registration_id,amount,status,verified)
    values(reg.id,0,'waived',true)
    on conflict(registration_id) do update set status='waived',amount=0,verified=true
      where registration_billing.status='unpaid';
  perform set_config('co_rnbd.staff_waiver','',true);
end; $$;

create function app_private.sync_on_appointment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name='users' then
    -- Runs after committee_link_on_verify and on_auth_user_created, including OAuth signup.
    perform app_private.sync_staff_registration(new.id,app_private.current_edition_year(),true);
  elsif tg_table_name='staff_roles' then
    perform app_private.sync_staff_registration(new.user_id,app_private.current_edition_year(),true);
  elsif tg_table_name='conference_staff' then
    perform app_private.sync_staff_registration(new.user_id,new.edition_year,true);
  elsif tg_table_name='session_chairs' then
    perform app_private.sync_staff_registration(new.user_id,
      (select edition_year from public.program_sessions where id=new.session_id),false);
  else
    perform app_private.sync_staff_registration(new.user_id,new.edition_year,false);
  end if;
  return new;
end; $$;
revoke all on function app_private.registration_appointment(uuid,integer),
  app_private.sync_staff_registration(uuid,integer,boolean), app_private.sync_on_appointment()
  from public, anon, authenticated, service_role;

create trigger staff_registration_verified after insert or update of email_confirmed_at,email on auth.users
  for each row when (new.email_confirmed_at is not null) execute function app_private.sync_on_appointment();
create trigger staff_registration_granted after insert or update of staff_role,expires_at,revoked_at on app_private.conference_staff
  for each row when (new.revoked_at is null) execute function app_private.sync_on_appointment();
create trigger staff_registration_chair after insert or update of role,is_super_admin on public.staff_roles
  for each row when (new.role='chair' and not new.is_super_admin) execute function app_private.sync_on_appointment();
create trigger waiver_on_chair_assignment after insert or update of user_id on public.session_chairs
  for each row execute function app_private.sync_on_appointment();
create trigger waiver_on_registration after insert or update of status on public.attendee_registrations
  for each row when (new.status='applied') execute function app_private.sync_on_appointment();


-- All rows created by a backfill share a timestamp. Present the assigned serial order.
drop function public.staff_list_registrations(integer);
create function public.staff_list_registrations(p_year integer)
returns table (
  registration_no text, full_name text, affiliation text, department text, position_title text,
  email text, category text, attendance_days date[], status text, confirmed boolean,
  checked_in_at timestamptz, applied_at timestamptz, payment_status text, fee_amount integer,
  payment_method text, paid_at timestamptz, registration_serial text, desk jsonb,
  staff_registered boolean, appointment text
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
      ) end, r.staff_registered, app_private.registration_appointment(r.user_id,p_year)
    from public.attendee_registrations r
    join public.profiles p on p.user_id = r.user_id
    left join public.registration_billing b on b.registration_id = r.id
    left join lateral (
      select x.action, x.acted_at, x.actor_id from app_private.registration_desk_actions x
      where can_process and x.registration_id = r.id order by x.acted_at desc, x.id desc limit 1
    ) a on true
    left join public.profiles ap on ap.user_id = a.actor_id
    where r.edition_year = p_year
    order by r.registration_serial;
  get diagnostics n = row_count;
  perform app_private.log_staff_access(p_year, 'registrations', n);
end; $$;
revoke all on function public.staff_list_registrations(integer) from public, anon, service_role;
grant execute on function public.staff_list_registrations(integer) to authenticated;


-- Pending email verification is not active staff access, even with a pre-linked account.
create or replace function public.chair_list_committee(p_year integer)
returns table (id uuid, staff_role text, full_name text, affiliation text, linked_email text,
  account_name text, active boolean, expires_at timestamptz, invited_email text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not app_private.is_chair() then raise exception 'Chair permission required'; end if;
  return query
    select r.id, r.staff_role, r.full_name, r.affiliation, lower(u.email), p.full_name,
      s.id is not null and u.email_confirmed_at is not null, s.expires_at, r.invited_email
    from app_private.committee_roster r
    left join auth.users u on u.id = r.user_id
    left join public.profiles p on p.user_id = r.user_id
    left join lateral (
      select c.id, c.expires_at from app_private.conference_staff c
      where c.user_id = r.user_id and c.edition_year = r.edition_year and c.staff_role = r.staff_role
        and c.revoked_at is null and now() < c.expires_at
      limit 1) s on true
    where r.edition_year = p_year
    order by r.sort_order, r.full_name;
end; $$;

create or replace function public.chair_list_staff(p_year integer)
returns table (id uuid, full_name text, email text, staff_role text, granted_at timestamptz, expires_at timestamptz,
  revoked_at timestamptz, active boolean, last_access_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not app_private.is_chair() then raise exception 'Chair permission required'; end if;
  return query
    select s.id, p.full_name, lower(u.email), s.staff_role, s.granted_at, s.expires_at, s.revoked_at,
      s.revoked_at is null and now() < s.expires_at and u.email_confirmed_at is not null,
      (select max(l.accessed_at) from app_private.staff_access_log l where l.user_id = s.user_id and l.edition_year = p_year)
    from app_private.conference_staff s join auth.users u on u.id = s.user_id
    left join public.profiles p on p.user_id = s.user_id
    where s.edition_year = p_year
    order by s.revoked_at nulls first, s.granted_at desc;
end; $$;

-- Keep existing serials. Append verified appointments in a deterministic order.
do $$
declare person record; yr integer:=app_private.current_edition_year();
begin
  for person in
    select u.id from auth.users u where u.email_confirmed_at is not null
      and app_private.registration_appointment(u.id,yr) is not null
    order by u.email_confirmed_at,u.id
  loop
    perform app_private.sync_staff_registration(person.id,yr,true);
  end loop;
end; $$;
notify pgrst, 'reload schema';
