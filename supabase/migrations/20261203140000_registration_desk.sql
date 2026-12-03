-- 참가 등록 확인 page (operator request 2026-12-03): the chair (현재 송경영 위원장) and the
-- secretariat (사무국) confirm, check in and cancel attendee registrations on a separate page.
--
-- * Access is the same chair + secretariat rule as the 회원 가입 list and the QR check-in admin.
--   Other committee roles, attendees and anonymous users are refused in the functions below.
-- * RLS on attendee_registrations is unchanged: staff do not write the table directly. They call
--   public.registration_desk_update, which makes one update per call with a transaction-local
--   marker. The guard trigger accepts that update only from a chair/secretariat caller and only
--   for: 확인 대기 -> 참가 확정, 참가 확정 -> 체크인, 확인 대기/참가 확정 (체크인 전) -> 취소.
-- * Status changes still enqueue the existing confirmed/cancelled mail through the existing
--   trigger, exactly as when the chair uses the operations page.
-- * Every desk action is written to app_private.registration_desk_actions (who, what, when). The
--   list shows the last action and its staff member's name. Rows cascade with the registration.
-- * The list returns the minimum needed at the desk: name, affiliation, email, category, days,
--   status, check-in time, payment status and amount. Reads are written to the staff access log.

create function app_private.registration_desk_role(p_year integer) returns text
language sql stable security definer set search_path = '' as $$
  select r from (select app_private.committee_access_role(p_year) as r) x where r in ('chair', 'secretariat');
$$;
revoke all on function app_private.registration_desk_role(integer) from public, anon, authenticated;

create table app_private.registration_desk_actions (
  id bigint generated always as identity primary key,
  registration_id uuid not null references public.attendee_registrations(id) on delete cascade,
  action text not null check (action in ('confirm', 'checkin', 'cancel')),
  actor_id uuid references auth.users(id) on delete set null,
  actor_role text not null check (actor_role in ('chair', 'secretariat')),
  acted_at timestamptz not null default now()
);
create index registration_desk_actions_registration_idx on app_private.registration_desk_actions(registration_id, acted_at desc);
create index registration_desk_actions_actor_idx on app_private.registration_desk_actions(actor_id);
alter table app_private.registration_desk_actions enable row level security;
revoke all on app_private.registration_desk_actions from public, anon, authenticated;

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

-- Document revocation: unchanged except that the registration desk update (marker + chair or
-- secretariat caller) is accepted alongside the registrant and the chair.
create or replace function app_private.revoke_changed_registration_documents()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 if tg_table_name='registration_billing' then
   if not app_private.is_chair() then raise exception 'Chair permission required'; end if;
   if (new.amount,new.status,new.payment_method,new.paid_at) is distinct from (old.amount,old.status,old.payment_method,old.paid_at) then
     update public.registration_documents set state='revoked',revocation_reason='등록비 또는 납부 확인 내역 변경' where registration_id=new.registration_id and kind in ('receipt','statement') and state='issued';
   end if;
 elsif new.status<>'confirmed' or new.checked_in_at is distinct from old.checked_in_at
   or new.attendance_days is distinct from old.attendance_days then
   if new.user_id<>auth.uid() and not app_private.is_chair()
     and not (current_setting('co_rnbd.registration_desk', true) = new.id::text
       and app_private.registration_desk_role(new.edition_year) is not null)
   then raise exception 'Registration permission required'; end if;
   update public.registration_documents set state='revoked',revocation_reason='참가 취소, 체크인 또는 참가일 변경'
    where registration_id=new.id and state='issued' and (new.status<>'confirmed' or (kind='attendance'
      and (new.checked_in_at is null or new.attendance_days is distinct from old.attendance_days)));
 end if;
 return new;
end; $function$;
revoke all on function app_private.revoke_changed_registration_documents() from public, anon, authenticated;

create function public.registration_desk_list(p_year integer)
returns table (id uuid, registration_no text, full_name text, affiliation text, email text, category text,
  attendance_days date[], status text, checked_in_at timestamptz, applied_at timestamptz,
  payment_status text, fee_amount integer, last_action text, last_action_at timestamptz, last_action_by text)
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if app_private.registration_desk_role(p_year) is null then raise exception 'Registration desk access required'; end if;
  return query
    select r.id, upper(left(r.id::text, 8)), p.full_name, p.affiliation, p.email, r.category, r.attendance_days,
      r.status, r.checked_in_at, r.created_at, coalesce(b.status, 'unpaid'), b.amount,
      a.action, a.acted_at, coalesce(nullif(btrim(ap.full_name), ''), '운영진')
    from public.attendee_registrations r
    join public.profiles p on p.user_id = r.user_id
    left join public.registration_billing b on b.registration_id = r.id
    left join lateral (
      select x.action, x.acted_at, x.actor_id from app_private.registration_desk_actions x
      where x.registration_id = r.id order by x.acted_at desc, x.id desc limit 1
    ) a on true
    left join public.profiles ap on ap.user_id = a.actor_id
    where r.edition_year = p_year
    order by r.created_at desc;
  get diagnostics n = row_count;
  perform app_private.log_staff_access(p_year, 'registration_desk', n);
end; $$;
revoke all on function public.registration_desk_list(integer) from public, anon;
grant execute on function public.registration_desk_list(integer) to authenticated;

create function public.registration_desk_update(p_id uuid, p_action text)
returns table (id uuid, status text, checked_in_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  reg public.attendee_registrations;
  r text;
begin
  if p_action is null or p_action not in ('confirm', 'checkin', 'cancel') then raise exception 'Unknown registration action'; end if;
  select * into reg from public.attendee_registrations x where x.id = p_id for update;
  if not found then raise exception 'Registration not found'; end if;
  r := app_private.registration_desk_role(reg.edition_year);
  if r is null then raise exception 'Registration desk access required'; end if;
  if p_action = 'confirm' and reg.status <> 'applied' then raise exception 'Only pending registrations can be confirmed'; end if;
  if p_action = 'checkin' and (reg.status <> 'confirmed' or reg.checked_in_at is not null) then
    raise exception 'Only confirmed registrations that are not checked in can be checked in';
  end if;
  if p_action = 'cancel' and (reg.status = 'cancelled' or reg.checked_in_at is not null) then
    raise exception 'Checked-in or cancelled registrations cannot be cancelled';
  end if;
  perform set_config('co_rnbd.registration_desk', reg.id::text, true);
  update public.attendee_registrations x set
    status = case p_action when 'confirm' then 'confirmed' when 'cancel' then 'cancelled' else x.status end,
    checked_in_at = case when p_action = 'checkin' then now() else x.checked_in_at end
  where x.id = reg.id;
  perform set_config('co_rnbd.registration_desk', '', true);
  insert into app_private.registration_desk_actions (registration_id, action, actor_id, actor_role)
    values (reg.id, p_action, (select auth.uid()), r);
  return query select x.id, x.status, x.checked_in_at from public.attendee_registrations x where x.id = reg.id;
end; $$;
revoke all on function public.registration_desk_update(uuid, text) from public, anon;
grant execute on function public.registration_desk_update(uuid, text) to authenticated;

notify pgrst, 'reload schema';
