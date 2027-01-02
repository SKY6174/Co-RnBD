-- Add the stored receipt number (접수 연번) to the delegated administrator's paper overview.
-- The access check and row scope are unchanged; a new result column requires recreating
-- the wrapper and its implementation.
set local lock_timeout = '5s';
drop function public.admin_paper_overview();
drop function app_private.rpc_admin_paper_overview();

create function app_private.rpc_admin_paper_overview()
returns table(id uuid, edition_year integer, title text, track text, status text, preferred_presentation text,
  final_presentation text, assigned_session text, contact_name text, contact_email text,
  created_at timestamptz, submitted_at timestamptz, receipt_no integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_conference_admin() then raise exception 'Admin required' using errcode = '42501'; end if;
  return query
    select p.id, p.edition_year, p.title, p.track, p.status, p.preferred_presentation, p.final_presentation,
      p.assigned_session, p.contact_name, p.contact_email, p.created_at, p.submitted_at, p.receipt_no
    from public.papers p where p.edition_year = app_private.current_edition_year()
      and p.status <> 'draft' and p.submitted_at is not null;
end; $$;
revoke all on function app_private.rpc_admin_paper_overview() from public, anon, authenticated, service_role;
grant execute on function app_private.rpc_admin_paper_overview() to authenticated;

create function public.admin_paper_overview()
returns table(id uuid, edition_year integer, title text, track text, status text, preferred_presentation text,
  final_presentation text, assigned_session text, contact_name text, contact_email text,
  created_at timestamptz, submitted_at timestamptz, receipt_no integer)
language sql stable security invoker set search_path = ''
begin atomic
  select * from app_private.rpc_admin_paper_overview();
end;
revoke all on function public.admin_paper_overview() from public, anon, authenticated, service_role;
grant execute on function public.admin_paper_overview() to authenticated;
notify pgrst, 'reload schema';
