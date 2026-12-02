-- Committee auto-link on sign-up (operator decision 2026-12-02).
--
-- The chair may record a committee member's email before that person has an account. Nothing is
-- sent and no account is created. When an account with exactly that email exists and its email is
-- verified (now or later), the roster entry is linked and the roster role is granted with the usual
-- expiry (event end + 30 days, KST). Email ownership is still proven by the person's own
-- verification, so the security model of chair_link_committee is unchanged.

alter table app_private.committee_roster
  add column invited_email text check (invited_email is null or invited_email = lower(btrim(invited_email))),
  add column invited_by uuid references auth.users(id) on delete set null,
  add column invited_at timestamptz;
create unique index committee_roster_invited_email_idx on app_private.committee_roster(edition_year, invited_email)
  where invited_email is not null;
create index committee_roster_invited_by_idx on app_private.committee_roster(invited_by);

-- Grant a roster entry's role to a verified account. Internal: callers check authority.
create function app_private.grant_committee_entry(p_roster_id uuid, p_user uuid, p_granted_by uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare entry app_private.committee_roster; event_end date; saved uuid;
begin
  select * into entry from app_private.committee_roster where id = p_roster_id;
  select end_date into event_end from public.conference_editions where year = entry.edition_year;
  if entry.id is null or event_end is null then raise exception 'Committee member not found'; end if;
  if ((event_end + 30)::timestamp at time zone 'Asia/Seoul') <= now() then raise exception 'Conference access period has ended'; end if;
  if exists (select 1 from app_private.committee_roster
    where edition_year = entry.edition_year and user_id = p_user and id <> entry.id) then
    raise exception 'This account is already linked to another committee member';
  end if;
  if entry.user_id is not null and entry.user_id <> p_user then
    update app_private.conference_staff set revoked_at = now(), revoked_by = p_granted_by
      where user_id = entry.user_id and edition_year = entry.edition_year and staff_role = entry.staff_role and revoked_at is null;
  end if;
  update app_private.conference_staff set revoked_at = now(), revoked_by = p_granted_by
    where user_id = p_user and edition_year = entry.edition_year and revoked_at is null;
  insert into app_private.conference_staff (user_id, edition_year, staff_role, granted_by, expires_at)
    values (p_user, entry.edition_year, entry.staff_role, p_granted_by, ((event_end + 30)::timestamp at time zone 'Asia/Seoul'))
    returning id into saved;
  update app_private.committee_roster set user_id = p_user where id = entry.id;
  return saved;
end; $$;
revoke all on function app_private.grant_committee_entry(uuid, uuid, uuid) from public, anon, authenticated;

-- Chair: link now if a verified account exists; otherwise record the email for auto-link.
-- Returns 'linked' or 'pending'.
drop function public.chair_link_committee(uuid, text);
create function public.chair_link_committee(p_roster_id uuid, p_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare entry app_private.committee_roster; normalized text := lower(btrim(coalesce(p_email, ''))); target uuid;
begin
  if auth.uid() is null or not app_private.is_chair() then raise exception 'Chair permission required'; end if;
  select * into entry from app_private.committee_roster where id = p_roster_id;
  if entry.id is null then raise exception 'Committee member not found'; end if;
  if normalized !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email address'; end if;
  if exists (select 1 from app_private.committee_roster
    where edition_year = entry.edition_year and invited_email = normalized and id <> entry.id) then
    raise exception 'This email is already recorded for another committee member';
  end if;
  update app_private.committee_roster set invited_email = normalized, invited_by = auth.uid(), invited_at = now()
    where id = entry.id;
  select id into target from auth.users where lower(email) = normalized and email_confirmed_at is not null;
  if target is null then return 'pending'; end if;
  perform app_private.grant_committee_entry(entry.id, target, auth.uid());
  return 'linked';
end; $$;

-- Auto-link when an invited email becomes a verified account. Never blocks sign-up.
create function app_private.link_committee_on_verify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare entry record;
begin
  if new.email_confirmed_at is null or new.email is null then return new; end if;
  for entry in
    select r.id, r.invited_by from app_private.committee_roster r
    join public.conference_editions e on e.year = r.edition_year
    where r.invited_email = lower(new.email) and r.user_id is distinct from new.id
      and ((e.end_date + 30)::timestamp at time zone 'Asia/Seoul') > now()
  loop
    begin
      perform app_private.grant_committee_entry(entry.id, new.id, entry.invited_by);
    exception when others then
      raise warning 'committee auto-link skipped for roster %: %', entry.id, sqlerrm;
    end;
  end loop;
  return new;
end; $$;
revoke all on function app_private.link_committee_on_verify() from public, anon, authenticated;

create trigger committee_link_on_verify
  after insert or update of email, email_confirmed_at on auth.users
  for each row execute function app_private.link_committee_on_verify();

-- Chair roster now shows the recorded email.
drop function public.chair_list_committee(integer);
create function public.chair_list_committee(p_year integer)
returns table (id uuid, staff_role text, full_name text, affiliation text, linked_email text,
  account_name text, active boolean, expires_at timestamptz, invited_email text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not app_private.is_chair() then raise exception 'Chair permission required'; end if;
  return query
    select r.id, r.staff_role, r.full_name, r.affiliation, lower(u.email), p.full_name,
      s.id is not null, s.expires_at, r.invited_email
    from app_private.committee_roster r
    left join auth.users u on u.id = r.user_id
    left join public.profiles p on p.user_id = r.user_id
    left join lateral (
      select c.id, c.expires_at from app_private.conference_staff c
      where c.user_id = r.user_id and c.edition_year = r.edition_year and c.staff_role = r.staff_role
        and c.revoked_at is null and now() < c.expires_at
      limit 1) s on true
    where r.edition_year = p_year
    order by r.sort_order, r.full_name;
end; $$;

-- Already-linked entries keep their linked account email on record.
update app_private.committee_roster r set invited_email = lower(u.email), invited_at = now()
  from auth.users u where u.id = r.user_id and r.invited_email is null;

do $$
declare f text;
begin
  foreach f in array array['public.chair_list_committee(integer)', 'public.chair_link_committee(uuid, text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
