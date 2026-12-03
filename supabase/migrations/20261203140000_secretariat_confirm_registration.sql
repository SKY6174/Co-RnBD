-- Let the secretariat confirm attendee registrations.
--
-- The table policy and the guard stay chair-only for direct updates. The secretariat (and the
-- chair) confirm through public.staff_confirm_registration, which changes one registration of
-- the edition from 'applied' to 'confirmed' and nothing else. The guard allows exactly that
-- update when it is made inside this function, using the same transaction-local marker pattern
-- as the QR self check-in. The confirmation email is queued by the existing status trigger.

-- Guard: unchanged except the staff confirmation exception before the non-chair rules.
create or replace function app_private.guard_attendee_registration()
returns trigger
language plpgsql
security definer
set search_path = ''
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
  -- Secretariat confirmation: only the update made by public.staff_confirm_registration.
  if tg_op = 'UPDATE' and not is_chair_user
    and current_setting('co_rnbd.staff_confirm', true) = new.id::text
    and app_private.checkin_admin_role(new.edition_year) = 'secretariat'
    and old.status = 'applied' and new.status = 'confirmed'
    and new.checked_in_at is not distinct from old.checked_in_at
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

-- Confirm one registration by the registration number shown in the staff list.
create function public.staff_confirm_registration(p_year integer, p_registration_no text)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare target uuid;
declare matches integer;
declare changed integer;
begin
  if app_private.checkin_admin_role(p_year) is null then
    raise exception 'Only the chair or the secretariat may confirm registrations';
  end if;
  select count(*) into matches from public.attendee_registrations
    where edition_year = p_year and upper(left(id::text, 8)) = upper(btrim(p_registration_no));
  if matches <> 1 then raise exception 'Registration not found'; end if;
  select id into target from public.attendee_registrations
    where edition_year = p_year and upper(left(id::text, 8)) = upper(btrim(p_registration_no));
  perform set_config('co_rnbd.staff_confirm', target::text, true);
  update public.attendee_registrations set status = 'confirmed' where id = target and status = 'applied';
  get diagnostics changed = row_count;
  perform set_config('co_rnbd.staff_confirm', '', true);
  if changed = 0 then raise exception 'Only registrations awaiting confirmation can be confirmed'; end if;
  perform app_private.log_staff_access(p_year, 'registration_confirm', 1);
  return upper(left(target::text, 8));
end;
$function$;

revoke all on function public.staff_confirm_registration(integer, text) from public, anon;
grant execute on function public.staff_confirm_registration(integer, text) to authenticated;
