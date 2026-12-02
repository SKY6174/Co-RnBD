-- Operator request 2026-12-02: 조직위원(organizing_member) and 학술위원(program_member) may also
-- read the personal lists on 운영 현황. Every committee role now has list access; reads stay
-- audited in app_private.staff_access_log and grants stay chair-issued, expiring and revocable.
create or replace function app_private.staff_access_role(p_year integer) returns text
language sql stable security definer set search_path = '' as $$
  select app_private.committee_access_role(p_year);
$$;
revoke all on function app_private.staff_access_role(integer) from public, anon, authenticated;

notify pgrst, 'reload schema';
