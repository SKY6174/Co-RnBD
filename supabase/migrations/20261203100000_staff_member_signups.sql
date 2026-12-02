-- 운영 현황 '회원 가입' tab (operator request 2026-12-03): site members by sign-up method
-- (email, Naver, Google). Restricted to the chair and the secretariat (현재 송경영 위원장과
-- 사무국 이동은·심현미·이은주); other committee roles are refused. Reads are written to the
-- staff access log like the other lists. Returns no passwords, tokens or provider profile data.
create function app_private.member_list_role(p_year integer) returns text
language sql stable security definer set search_path = '' as $$
  select r from (select app_private.committee_access_role(p_year) as r) x where r in ('chair', 'secretariat');
$$;
revoke all on function app_private.member_list_role(integer) from public, anon, authenticated;

create function public.staff_list_members(p_year integer)
returns table (full_name text, affiliation text, email text, providers text[], verified boolean,
  signed_up_at timestamptz, last_sign_in_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if app_private.member_list_role(p_year) is null then raise exception 'Member list access restricted'; end if;
  return query
    select p.full_name, p.affiliation, lower(u.email),
      coalesce((select array_agg(distinct case i.provider when 'custom:naver' then 'naver' else i.provider end
        order by case i.provider when 'custom:naver' then 'naver' else i.provider end)
        from auth.identities i where i.user_id = u.id), array[]::text[]),
      u.email_confirmed_at is not null, u.created_at, u.last_sign_in_at
    from auth.users u
    left join public.profiles p on p.user_id = u.id
    where u.deleted_at is null and not u.is_anonymous
    order by u.created_at desc;
  get diagnostics n = row_count;
  perform app_private.log_staff_access(p_year, 'members', n);
end; $$;

revoke all on function public.staff_list_members(integer) from public, anon;
grant execute on function public.staff_list_members(integer) to authenticated;

notify pgrst, 'reload schema';
