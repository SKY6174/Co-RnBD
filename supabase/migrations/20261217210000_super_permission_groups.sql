-- Current-edition memberships for the super administrator's permission panel.
-- The existing chair-only private registration gate checks staff_roles.is_super_admin.
create function app_private.permission_group_members(p_year integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if app_private.registration_desk_role(p_year) is distinct from 'chair' then
    raise exception 'Super admin required' using errcode='42501';
  end if;
  with live as (
    select s.id, s.user_id, s.staff_role, s.is_admin, s.expires_at, lower(u.email) as email,
      u.email_confirmed_at is not null as verified,
      coalesce(nullif(btrim(p.full_name),''),'이름 미입력') as full_name
    from app_private.conference_staff s
    join auth.users u on u.id = s.user_id
    left join public.profiles p on p.user_id = u.id
    where s.edition_year=p_year and s.revoked_at is null and s.expires_at>now()
      and u.deleted_at is null and not u.is_anonymous
      and (u.banned_until is null or u.banned_until<=now())
  ), appointments as (
    select coalesce(s.staff_role,r.staff_role) as role, coalesce(s.user_id,r.user_id) as account,
      coalesce(r.full_name,s.full_name) as name, coalesce(s.email,r.invited_email) as email,
      s.id, s.expires_at, s.is_admin, s.verified, r.invited_email=s.email as linked
    from live s full join (select * from app_private.committee_roster where edition_year=p_year) r
      on r.user_id=s.user_id and r.staff_role=s.staff_role
  ), members as (
    select case when a.role<>'secretariat' then a.role
                when a.is_admin and a.linked then 'secretariat_1' else 'secretariat_2' end as group_key,
      a.name, a.email, a.id as appointment_id, a.expires_at, a.id is not null and a.verified as active,
      a.role='secretariat' and a.id is not null and coalesce(a.linked,false) as roster_linked,
      null::text as detail
    from appointments a
    where not exists (select 1 from public.staff_roles sr where sr.user_id=a.account and sr.is_super_admin)
    union all
    select 'reviewer', min(c.display_name), c.email, null, null,
      bool_or(c.active) and exists (select 1 from auth.users u where lower(u.email)=c.email
        and u.email_confirmed_at is not null and u.deleted_at is null
        and (u.banned_until is null or u.banned_until<=now())),
      false, '활성 분야 ' || count(*) filter (where c.active) || '개'
    from public.review_committee c where c.edition_year=p_year and c.committee_role='reviewer'
    group by c.email
    union all
    select 'session_chair', coalesce(nullif(btrim(p.full_name),''),'이름 미입력'), lower(u.email),
      null, null, true, false, string_agg(ps.title, ' · ' order by ps.starts_at,ps.id)
    from public.session_chairs sc join public.program_sessions ps on ps.id=sc.session_id
    join auth.users u on u.id=sc.user_id left join public.profiles p on p.user_id=sc.user_id
    where ps.edition_year=p_year group by sc.user_id,p.full_name,u.email
  )
  select coalesce(jsonb_agg(to_jsonb(m) order by m.group_key, m.active desc, m.name, m.email),'[]'::jsonb)
    into result from members m;
  return result;
end;
$$;

create function public.permission_group_members(p_year integer) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select app_private.permission_group_members(p_year);
$$;
revoke all on function app_private.permission_group_members(integer), public.permission_group_members(integer)
  from public, anon, service_role;
grant execute on function app_private.permission_group_members(integer), public.permission_group_members(integer)
  to authenticated;

-- Keep the existing appointment and expiry rules. Never replace a different
-- live role, grant a chair flag or relink another person's invitation here.
create function app_private.manage_permission_member(
  p_year integer, p_group text, p_email text, p_action text, p_id uuid
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  target_id uuid;
  membership app_private.conference_staff;
  address text := lower(btrim(p_email));
  role_key text := case when p_group in ('secretariat_1','secretariat_2') then 'secretariat' else p_group end;
  first_tier boolean := p_group='secretariat_1';
begin
  if app_private.registration_desk_role(p_year) is distinct from 'chair' then
    raise exception 'Super admin required' using errcode='42501';
  end if;
  if p_group is null or p_group not in ('co_chair','organizing_chair','organizing_member',
      'program_chair','program_member','secretariat_1','secretariat_2')
      or p_action is null or p_action not in ('appoint','remove','switch_tier')
      or (p_action='appoint')<>(p_id is null) or (p_action='switch_tier' and role_key<>'secretariat') then
    raise exception 'Invalid group action' using errcode='22023';
  end if;
  select u.id into target_id from auth.users u where lower(u.email)=address and (u.email_confirmed_at is not null or p_action='remove')
    and u.deleted_at is null and not u.is_anonymous and (u.banned_until is null or u.banned_until<=now())
    for update;
  if target_id is null or exists(select 1 from public.staff_roles sr where sr.user_id=target_id and sr.role='chair') then
    raise exception 'Verified non-chair account required';
  end if;
  select * into membership from app_private.conference_staff s
    where s.edition_year=p_year and s.user_id=target_id and s.revoked_at is null and s.expires_at>now()
    for update;
  if p_action='appoint' then
    if membership.id is not null then raise exception 'Already appointed'; end if;
    p_id:=public.chair_grant_staff(p_year,address,role_key,null);
  else
    if membership.id is distinct from p_id or membership.staff_role<>role_key
        or membership.is_admin<>first_tier then raise exception 'Appointment changed'; end if;
    if p_action='remove' then
      perform public.chair_revoke_staff(p_id);
      return;
    end if;
    first_tier:=not first_tier;
  end if;
  if role_key='secretariat' then
    if first_tier then
      if exists(select 1 from app_private.committee_roster r where r.edition_year=p_year
          and (r.user_id=target_id or r.invited_email=address)) then
        perform 1 from app_private.committee_roster r where r.edition_year=p_year
          and r.user_id=target_id and r.invited_email=address and r.staff_role='secretariat' for update;
        if not found then raise exception 'Check roster link'; end if;
      else
        insert into app_private.committee_roster
          (edition_year,staff_role,full_name,affiliation,invited_email,user_id,invited_by,invited_at)
        select p_year,'secretariat',btrim(pr.full_name),coalesce(pr.affiliation,''),address,target_id,auth.uid(),now()
          from public.profiles pr where pr.user_id=target_id and nullif(btrim(pr.full_name),'') is not null;
        if not found then raise exception 'Check roster link'; end if;
      end if;
    end if;
    update app_private.conference_staff set is_admin=first_tier
      where id=p_id and user_id=target_id and staff_role='secretariat' and edition_year=p_year
        and revoked_at is null and expires_at>now();
    if not found then raise exception 'Appointment changed'; end if;
  end if;
end;
$$;

create function public.manage_permission_member(
  p_year integer, p_group text, p_email text, p_action text, p_id uuid
) returns void language sql security invoker set search_path = '' as $$
  select app_private.manage_permission_member(p_year,p_group,p_email,p_action,p_id);
$$;
revoke all on function app_private.manage_permission_member(integer,text,text,text,uuid),
  public.manage_permission_member(integer,text,text,text,uuid) from public, anon, service_role;
grant execute on function app_private.manage_permission_member(integer,text,text,text,uuid),
  public.manage_permission_member(integer,text,text,text,uuid) to authenticated;
