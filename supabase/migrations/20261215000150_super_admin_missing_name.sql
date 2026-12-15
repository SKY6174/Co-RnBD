-- Keep profile self-service and identity protection intact. Only a super admin
-- filling the name alone may leave an unfinished account's affiliation empty.
create or replace function app_private.guard_profile_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.user_id <> old.user_id or new.email is distinct from old.email then
    raise exception 'Identity fields cannot be changed';
  end if;
  if btrim(new.affiliation) = ''
    and old.full_name ~ U&'^[[:space:]\00A0\3000\FEFF]*$'
    and new.full_name !~ U&'^[[:space:]\00A0\3000\FEFF]*$'
    and (to_jsonb(new) - 'full_name') = (to_jsonb(old) - 'full_name')
    and exists (select 1 from public.staff_roles s
      where s.user_id = auth.uid() and s.role = 'chair' and s.is_super_admin)
  then
    return new;
  end if;
  if btrim(new.full_name) = '' or btrim(new.affiliation) = '' then
    raise exception 'Name and affiliation are required';
  end if;
  return new;
end;
$$;

-- Both staff lists already provide a second identifier. Refuse stale rows
-- without returning user IDs or extending direct UPDATE privileges.
create function app_private.fill_missing_member_name(
  p_email text, p_name text, p_registration_id uuid, p_signed_up_at timestamptz
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  target_year integer := app_private.current_edition_year();
  clean_name text := regexp_replace(p_name, U&'^[[:space:]\00A0\3000\FEFF]+|[[:space:]\00A0\3000\FEFF]+$', '', 'g');
begin
  if auth.uid() is null or app_private.registration_desk_role(target_year) is distinct from 'chair' then
    raise exception 'Super admin required' using errcode = '42501';
  end if;
  if clean_name is null or char_length(clean_name) not between 1 and 120 or clean_name ~ '[[:cntrl:]]' then
    raise exception 'Invalid member name' using errcode = '22023';
  end if;

  update public.profiles p set full_name = clean_name
    from auth.users u
    where u.id = p.user_id and u.deleted_at is null and not u.is_anonymous
      and lower(u.email) = lower(p_email) and lower(p.email) = lower(p_email)
      and p.full_name ~ U&'^[[:space:]\00A0\3000\FEFF]*$'
      and (
        (p_registration_id is null and u.created_at = p_signed_up_at)
        or (p_signed_up_at is null and exists (
          select 1 from public.attendee_registrations r
          where r.id = p_registration_id and r.user_id = p.user_id and r.edition_year = target_year
        ))
      );
  if not found then raise exception 'Member name or account changed'; end if;
  return clean_name;
end;
$$;
revoke all on function app_private.fill_missing_member_name(text,text,uuid,timestamptz) from public, anon, service_role;
grant execute on function app_private.fill_missing_member_name(text,text,uuid,timestamptz) to authenticated;

create function public.fill_missing_member_name(
  p_email text, p_name text, p_registration_id uuid, p_signed_up_at timestamptz
) returns text
language sql security invoker set search_path = '' as $$
  select app_private.fill_missing_member_name(p_email, p_name, p_registration_id, p_signed_up_at);
$$;
revoke all on function public.fill_missing_member_name(text,text,uuid,timestamptz) from public, anon, service_role;
grant execute on function public.fill_missing_member_name(text,text,uuid,timestamptz) to authenticated;
notify pgrst, 'reload schema';
