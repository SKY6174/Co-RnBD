-- One snapshot for the signed-in user's menu and workspace. The same RLS
-- policies and role functions still authorize the underlying reads and writes.
create function public.portal_access() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'user_id', me.id,
    'edition', jsonb_build_object('year', e.year, 'title', e.title,
      'start_date', e.start_date, 'end_date', e.end_date, 'venue', e.venue, 'status', e.status),
    'role', case
      when r.role = 'chair' then case when r.is_super_admin then 'super_admin' else 'chair' end
      when public.is_conference_admin() then 'admin'
    end,
    'staff_role', a.staff_role,
    'expires_at', a.expires_at,
    'desk_role', public.review_desk_role(),
    'session_chair', exists (
      select 1 from public.session_chairs c
      join public.program_sessions s on s.id = c.session_id
      where c.user_id = me.id and s.edition_year = e.year
    )
  )
  from public.conference_editions e
  cross join (select auth.uid() as id) me
  left join public.staff_roles r on r.user_id = me.id
  left join lateral public.staff_my_access(e.year) a on true
  where e.status = 'current' and me.id is not null;
$$;

revoke all on function public.portal_access() from public, anon, service_role;
grant execute on function public.portal_access() to authenticated;
