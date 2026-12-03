-- Show the per-edition registration serial (등록연번 001) alongside the existing UUID-based
-- registration_no on the registration desk and staff lists. Bodies are the live definitions with one
-- extra trailing column. A new return column needs drop/create (no data is touched), so grants are
-- restored to the live state: execute for authenticated only.

drop function public.staff_list_registrations(integer);
drop function public.registration_desk_list(integer);

create function public.staff_list_registrations(p_year integer)
 returns table(registration_no text, full_name text, affiliation text, department text, position_title text, email text, category text, attendance_days date[], status text, confirmed boolean, checked_in_at timestamp with time zone, applied_at timestamp with time zone, payment_status text, fee_amount integer, payment_method text, paid_at timestamp with time zone, registration_serial text)
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare n integer;
begin
  if app_private.staff_access_role(p_year) is null then raise exception 'Staff list access required'; end if;
  return query
    select upper(left(r.id::text, 8)), p.full_name, p.affiliation, p.department, p.position_title, p.email,
      r.category, r.attendance_days, r.status, r.status = 'confirmed', r.checked_in_at, r.created_at,
      coalesce(b.status, 'unpaid'), b.amount, b.payment_method, b.paid_at,
      lpad(r.registration_serial::text, greatest(3, length(r.registration_serial::text)), '0')
    from public.attendee_registrations r
    join public.profiles p on p.user_id = r.user_id
    left join public.registration_billing b on b.registration_id = r.id
    where r.edition_year = p_year
    order by r.created_at;
  get diagnostics n = row_count;
  perform app_private.log_staff_access(p_year, 'registrations', n);
end; $function$;

create function public.registration_desk_list(p_year integer)
 returns table(id uuid, registration_no text, full_name text, affiliation text, email text, category text, attendance_days date[], status text, checked_in_at timestamp with time zone, applied_at timestamp with time zone, payment_status text, fee_amount integer, last_action text, last_action_at timestamp with time zone, last_action_by text, registration_serial text)
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare n integer;
begin
  if app_private.registration_desk_role(p_year) is null then raise exception 'Registration desk access required'; end if;
  return query
    select r.id, upper(left(r.id::text, 8)), p.full_name, p.affiliation, p.email, r.category, r.attendance_days,
      r.status, r.checked_in_at, r.created_at, coalesce(b.status, 'unpaid'), b.amount,
      a.action, a.acted_at, coalesce(nullif(btrim(ap.full_name), ''), '운영진'),
      lpad(r.registration_serial::text, greatest(3, length(r.registration_serial::text)), '0')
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
end; $function$;

revoke all on function public.staff_list_registrations(integer) from public, anon, service_role;
revoke all on function public.registration_desk_list(integer) from public, anon, service_role;
grant execute on function public.staff_list_registrations(integer) to authenticated;
grant execute on function public.registration_desk_list(integer) to authenticated;
