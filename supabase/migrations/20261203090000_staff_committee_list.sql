-- 운영 현황 '위원회' tab (operator request 2026-12-02): committee roster with account status.
-- Same access rule and audit log as the other staff lists. Returns the member's recorded email
-- (the address used for sign-up), never other account data.
create function public.staff_list_committee(p_year integer)
returns table (staff_role text, full_name text, affiliation text, email text, account_state text,
  expires_at timestamptz, last_access_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if app_private.staff_access_role(p_year) is null then raise exception 'Staff list access required'; end if;
  return query
    select r.staff_role, r.full_name, r.affiliation, r.invited_email,
      case
        when s.id is not null and u.email_confirmed_at is not null then 'active'
        when r.user_id is not null then 'unverified'
        when r.invited_email is not null then 'pending'
        else 'no_email' end,
      s.expires_at,
      (select max(l.accessed_at) from app_private.staff_access_log l where l.user_id = r.user_id and l.edition_year = p_year)
    from app_private.committee_roster r
    left join auth.users u on u.id = r.user_id
    left join lateral (
      select c.id, c.expires_at from app_private.conference_staff c
      where c.user_id = r.user_id and c.edition_year = r.edition_year and c.staff_role = r.staff_role
        and c.revoked_at is null and now() < c.expires_at
      limit 1) s on true
    where r.edition_year = p_year
    order by r.sort_order, r.full_name;
  get diagnostics n = row_count;
  perform app_private.log_staff_access(p_year, 'committee', n);
end; $$;

revoke all on function public.staff_list_committee(integer) from public, anon;
grant execute on function public.staff_list_committee(integer) to authenticated;

notify pgrst, 'reload schema';
