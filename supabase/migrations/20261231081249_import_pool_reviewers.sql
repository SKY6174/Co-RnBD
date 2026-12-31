-- Import only new email identities for the current pool. Preserve all existing
-- committee roles and inactive records. Account binding stays with the table trigger.
create function public.import_pool_reviewers(p_year integer, p_reviewers jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
set lock_timeout = '4s'
as $$
declare
  item jsonb;
  address text;
  added integer := 0;
begin
  if auth.uid() is null or p_year is null or p_year is distinct from app_private.current_edition_year()
    or app_private.can_edit_review_roster(p_year, 'reviewer') is not true then
    raise exception 'Reviewer import not allowed' using errcode = '42501';
  end if;
  if jsonb_typeof(p_reviewers) is distinct from 'array' then
    raise exception 'Expected an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_reviewers) not between 1 and 500 then
    raise exception 'Expected 1 to 500 reviewers' using errcode = '22023';
  end if;

  for item in select value from jsonb_array_elements(p_reviewers) loop
    if jsonb_typeof(item) <> 'object'
      or jsonb_typeof(item->'email') is distinct from 'string'
      or jsonb_typeof(item->'display_name') is distinct from 'string'
      or jsonb_typeof(item->'active') is distinct from 'boolean'
      or jsonb_typeof(item->'tracks') is distinct from 'array'
      or jsonb_typeof(item->'specialties') is distinct from 'array' then
      raise exception 'Invalid reviewer fields' using errcode = '22023';
    end if;
    address := lower(btrim(item->>'email'));
    if item - array['display_name','email','tracks','specialties','active'] <> '{}'::jsonb
      or length(address) > 254
      or address !~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+\.[^[:space:][:cntrl:]@]+$'
      or length(btrim(item->>'display_name')) not between 1 and 120
      or item->>'display_name' ~ '[[:cntrl:]]'
      or jsonb_array_length(item->'tracks') not between 1 and 4
      or exists (select 1 from jsonb_array_elements(item->'tracks')
        where jsonb_typeof(value) <> 'string'
          or value #>> '{}' not in ('master_eng','master_sci','industry_joint','convergence_etc'))
      or jsonb_array_length(item->'specialties') > 8
      or exists (select 1 from jsonb_array_elements(item->'specialties')
        where jsonb_typeof(value) <> 'string' or length(btrim(value #>> '{}')) not between 1 and 40
          or value #>> '{}' ~ '[[:cntrl:]]') then
      raise exception 'Invalid reviewer data' using errcode = '22023';
    end if;
  end loop;

  -- The unique constraint is per track and role. Serialize with other imports
  -- and ordinary writes, then re-read the pool before inserting across tracks.
  lock table public.review_committee in share row exclusive mode;
  with candidates as (
    select distinct on (lower(btrim(value->>'email'))) lower(btrim(value->>'email')) as email, value as entry
    from jsonb_array_elements(p_reviewers) with ordinality
    order by lower(btrim(value->>'email')), ordinality
  ), inserted as (
    insert into public.review_committee
      (edition_year, track, committee_role, display_name, email, specialties, active)
    select p_year, t.track, 'reviewer', btrim(c.entry->>'display_name'), c.email,
      array(select btrim(value) from jsonb_array_elements_text(c.entry->'specialties')),
      (c.entry->>'active')::boolean
    from candidates c
    cross join lateral (select distinct value as track from jsonb_array_elements_text(c.entry->'tracks')) t
    where not exists (select 1 from public.review_committee prior
      where prior.edition_year = p_year and prior.email = c.email)
    returning email
  )
  select count(distinct email) into added from inserted;
  return jsonb_build_object('added', added, 'skipped', jsonb_array_length(p_reviewers) - added);
end;
$$;

revoke all on function public.import_pool_reviewers(integer, jsonb) from public, anon, service_role;
grant execute on function public.import_pool_reviewers(integer, jsonb) to authenticated;
notify pgrst, 'reload schema';
