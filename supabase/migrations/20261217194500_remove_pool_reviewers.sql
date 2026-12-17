-- Remove only the selected reviewer memberships, never the account, editor
-- appointments, assignments or reviews. Do not grant table DELETE to clients.
create function app_private.remove_pool_reviewers(p_year integer, p_email text, p_ids uuid[])
returns integer language plpgsql security definer set search_path = '' as $$
declare
  removed integer;
begin
  if not exists (
    select 1 from public.staff_roles s
    where s.user_id = auth.uid() and s.role = 'chair' and s.is_super_admin
  ) then
    raise exception 'Super admin required' using errcode = '42501';
  end if;
  if p_year is null or p_year is distinct from app_private.current_edition_year()
      or nullif(btrim(p_email), '') is null or coalesce(cardinality(p_ids), 0) = 0 then
    raise exception 'Invalid reviewer selection' using errcode = '22023';
  end if;

  delete from public.review_committee c
    where c.edition_year = p_year and c.email = lower(btrim(p_email))
      and c.committee_role = 'reviewer' and c.id = any(p_ids);
  get diagnostics removed = row_count;
  -- A changed, missing, duplicate or out-of-scope entry aborts the whole request.
  if removed <> cardinality(p_ids) then
    raise exception 'Reviewer selection changed' using errcode = 'P0001';
  end if;
  return removed;
end;
$$;
revoke all on function app_private.remove_pool_reviewers(integer, text, uuid[]) from public, anon, service_role;
grant execute on function app_private.remove_pool_reviewers(integer, text, uuid[]) to authenticated;

create function public.remove_pool_reviewers(p_year integer, p_email text, p_ids uuid[])
returns integer language sql security invoker set search_path = '' as $$
  select app_private.remove_pool_reviewers(p_year, p_email, p_ids);
$$;
revoke all on function public.remove_pool_reviewers(integer, text, uuid[]) from public, anon, service_role;
grant execute on function public.remove_pool_reviewers(integer, text, uuid[]) to authenticated;
