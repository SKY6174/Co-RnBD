-- Operator requests 2026-12-02:
-- 1. Brand: every "Co-R&BD" reads "TVET Co-R&BD".
-- 2. Committee members get their committee role as soon as they sign up with their recorded email.
--    The grant is written at sign-up; access still requires a verified email
--    (app_private.committee_access_role checks email_confirmed_at), and unverified accounts
--    cannot sign in on this project.
-- 3. The secretariat gets accounts without a sign-up step: the chair creates a verified email
--    account for a secretariat roster entry. The password is random and unknown to anyone; the
--    person sets their own through 비밀번호 재설정, which proves mailbox ownership at first login.

-- 1. Brand in data and generated text.
update public.conference_editions set title = 'TVET ' || title
  where title like 'Co-R&BD Conference%';

do $$
declare f text; def text;
begin
  foreach f in array array['public.create_conference_edition(integer)', 'app_private.announcement_payload(app_private.announcements, text, text)'] loop
    if to_regprocedure(f) is null then raise exception 'Missing function %', f; end if;
    def := pg_get_functiondef(to_regprocedure(f));
    if def ~ '''Co-R&BD Conference' then
      execute replace(def, '''Co-R&BD Conference', '''TVET Co-R&BD Conference');
    end if;
  end loop;
end $$;

-- 2. Link at sign-up (insert) as well as on email change or verification.
create or replace function app_private.link_committee_on_verify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare entry record;
begin
  if new.email is null then return new; end if;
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

-- 3. Chair: create a verified account for a secretariat roster entry.
create function public.chair_create_committee_account(p_roster_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare entry app_private.committee_roster; new_id uuid := gen_random_uuid();
begin
  if auth.uid() is null or not app_private.is_chair() then raise exception 'Chair permission required'; end if;
  select * into entry from app_private.committee_roster where id = p_roster_id;
  if entry.id is null then raise exception 'Committee member not found'; end if;
  if entry.staff_role <> 'secretariat' then raise exception 'Direct account creation is limited to the secretariat'; end if;
  if entry.invited_email is null then raise exception 'Record the member email first'; end if;
  if exists (select 1 from auth.users where lower(email) = entry.invited_email) then
    raise exception 'An account with this email already exists';
  end if;

  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token)
  values ('00000000-0000-0000-0000-000000000000', new_id, 'authenticated', 'authenticated', entry.invited_email,
    extensions.crypt(gen_random_uuid()::text || gen_random_uuid()::text, extensions.gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('full_name', entry.full_name), now(), now(),
    '', '', '', '', '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at)
  values (gen_random_uuid(), new_id, new_id::text, 'email',
    jsonb_build_object('sub', new_id::text, 'email', entry.invited_email, 'email_verified', true, 'phone_verified', false),
    now(), now());
  update public.profiles set affiliation = entry.affiliation where user_id = new_id and affiliation = '';
  -- The sign-up trigger has linked the entry; make sure it did.
  if not exists (select 1 from app_private.committee_roster where id = entry.id and user_id = new_id) then
    perform app_private.grant_committee_entry(entry.id, new_id, auth.uid());
  end if;
  return new_id;
end; $$;
revoke all on function public.chair_create_committee_account(uuid) from public, anon;
grant execute on function public.chair_create_committee_account(uuid) to authenticated;

notify pgrst, 'reload schema';
