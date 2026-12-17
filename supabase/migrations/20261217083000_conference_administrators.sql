-- Delegation belongs to one appointment. Replacing/revoking the appointment ends it.
-- No email addresses or personal grants are part of this migration.
alter table app_private.conference_staff
  add column is_admin boolean not null default false,
  add constraint admin_requires_secretariat check (not is_admin or staff_role = 'secretariat');

create function public.is_conference_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from app_private.conference_staff s
    join auth.users u on u.id = s.user_id
    join app_private.committee_roster r on r.user_id = s.user_id
      and r.edition_year = s.edition_year and r.staff_role = s.staff_role
      and r.invited_email = lower(u.email)
    where s.user_id = auth.uid() and s.edition_year = app_private.current_edition_year()
      and s.staff_role = 'secretariat' and s.is_admin and s.revoked_at is null and now() < s.expires_at
      and u.email_confirmed_at is not null and not u.is_anonymous and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= now())
  );
$$;
revoke all on function public.is_conference_admin() from public, anon;
grant execute on function public.is_conference_admin() to authenticated;

-- Keep the internal secretariat role for registration, attendance, lists and fees.
-- No new chair, auth, profile, review, paper or file policies.
create policy admin_settings on public.conference_settings for update to authenticated
  using ((select public.is_conference_admin()) and edition_year = (select app_private.current_edition_year()));
create policy admin_speakers on public.program_speakers for all to authenticated
  using ((select public.is_conference_admin()) and edition_year = (select app_private.current_edition_year()));
create policy admin_sessions on public.program_sessions for all to authenticated
  using ((select public.is_conference_admin()) and edition_year = (select app_private.current_edition_year()));
create policy admin_session_speakers on public.program_session_speakers for all to authenticated
  using ((select public.is_conference_admin()) and exists (
    select 1 from public.program_sessions s join public.program_speakers p on p.edition_year = s.edition_year
    where s.id = session_id and p.id = speaker_id and s.edition_year = (select app_private.current_edition_year())
  ));
create policy admin_session_chairs on public.session_chairs for all to authenticated
  using ((select public.is_conference_admin()) and exists (
    select 1 from public.program_sessions s where s.id = session_id
      and s.edition_year = (select app_private.current_edition_year())
  ));
create policy admin_presentations on public.session_presentations for all to authenticated
  using ((select public.is_conference_admin()) and exists (
    select 1 from public.program_sessions s where s.id = session_id
      and s.edition_year = (select app_private.current_edition_year())
  ));

create policy admin_registrations on public.attendee_registrations for select to authenticated
  using ((select public.is_conference_admin()) and edition_year = (select app_private.current_edition_year()));
-- Issuer writes evaluate this immutable JSON shape check as the caller.
grant execute on function app_private.valid_signatories(jsonb) to authenticated;
create policy admin_issuer_insert on public.document_issuers for insert to authenticated
  with check ((select public.is_conference_admin()) and edition_year = (select app_private.current_edition_year()));
create policy admin_issuer_update on public.document_issuers for update to authenticated
  using ((select public.is_conference_admin()) and edition_year = (select app_private.current_edition_year()));

create function app_private.admin_registration(p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_conference_admin() and exists (
    select 1 from public.attendee_registrations r
    where r.id = p_id and r.edition_year = app_private.current_edition_year()
  );
$$;
revoke all on function app_private.admin_registration(uuid) from public, anon;
grant execute on function app_private.admin_registration(uuid) to authenticated;

create policy admin_billing_read on public.registration_billing for select to authenticated
  using (app_private.admin_registration(registration_id));
create policy admin_billing_insert on public.registration_billing for insert to authenticated
  with check (app_private.admin_registration(registration_id));
create policy admin_billing_update on public.registration_billing for update to authenticated
  using (app_private.admin_registration(registration_id));
create policy admin_documents on public.registration_documents for select to authenticated
  using (app_private.admin_registration(registration_id));

-- Hold the same registration lock as the original invoker RPCs without granting
-- unrestricted UPDATE on attendee_registrations. Authorize before reading a document.
create or replace function public.issue_registration_document(p_registration_id uuid, p_kind text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare document_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  perform 1 from public.attendee_registrations where id = p_registration_id
    and (user_id = auth.uid() or app_private.is_chair() or app_private.admin_registration(id))
    for no key update;
  if not found then raise exception 'Registration permission required'; end if;
  select id into document_id from public.registration_documents
    where registration_id = p_registration_id and kind = p_kind and state = 'issued';
  if document_id is not null then return document_id; end if;
  insert into public.registration_documents(registration_id, kind, document_no, snapshot, issued_by)
    values (p_registration_id, p_kind, '', '{}'::jsonb, auth.uid()) returning id into document_id;
  return document_id;
end; $$;

create or replace function public.revoke_registration_document(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare registration uuid;
begin
  select registration_id into registration from public.registration_documents where id = p_id;
  if auth.uid() is null or not (app_private.is_chair() or app_private.admin_registration(registration)) then
    raise exception 'Chair permission required';
  end if;
  perform 1 from public.attendee_registrations where id = registration for no key update;
  update public.registration_documents set state = 'revoked', revocation_reason = btrim(p_reason)
    where id = p_id and state = 'issued';
  if not found then raise exception 'Document changed; reload'; end if;
end; $$;
revoke all on function public.issue_registration_document(uuid,text), public.revoke_registration_document(uuid,text)
  from public, anon;
grant execute on function public.issue_registration_document(uuid,text), public.revoke_registration_document(uuid,text)
  to authenticated;

-- The only lookup outside the current participant/session lists is an exact
-- verified email when assigning a session chair. Never expose a profiles directory.
create function public.admin_contacts(p_user_ids uuid[] default null, p_email text default null)
returns table(user_id uuid, full_name text, affiliation text, email text)
language plpgsql stable security definer set search_path = '' as $$
declare y integer := app_private.current_edition_year();
begin
  if not public.is_conference_admin() then raise exception 'Admin required' using errcode = '42501'; end if;
  if p_email is not null then
    return query
      select u.id, null::text, null::text, null::text from auth.users u
      where lower(u.email) = lower(btrim(p_email)) and u.email_confirmed_at is not null
        and not u.is_anonymous and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now());
    return;
  end if;
  return query
    select p.user_id, p.full_name, p.affiliation, p.email from public.profiles p
    where p.user_id = any(p_user_ids) and (
      exists (select 1 from public.attendee_registrations r where r.user_id = p.user_id and r.edition_year = y)
      or exists (select 1 from public.session_chairs c join public.program_sessions s on c.session_id = s.id
        where c.user_id = p.user_id and s.edition_year = y)
    );
end; $$;

create function public.admin_paper_overview()
returns table(id uuid, edition_year integer, title text, track text, status text, preferred_presentation text,
  final_presentation text, assigned_session text, contact_name text, contact_email text,
  created_at timestamptz, submitted_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_conference_admin() then raise exception 'Admin required' using errcode = '42501'; end if;
  return query
    select p.id, p.edition_year, p.title, p.track, p.status, p.preferred_presentation, p.final_presentation,
      p.assigned_session, p.contact_name, p.contact_email, p.created_at, p.submitted_at
    from public.papers p where p.edition_year = app_private.current_edition_year()
      and p.status <> 'draft' and p.submitted_at is not null;
end; $$;
revoke all on function public.admin_contacts(uuid[],text), public.admin_paper_overview() from public, anon;
grant execute on function public.admin_contacts(uuid[],text), public.admin_paper_overview() to authenticated;

-- Amend just the authorization expressions in the existing routines. This keeps
-- document snapshots, report validation and mail confirmation checks intact.
do $guards$
declare
  item record;
  definition text;
  guard constant text := 'app_private.is_chair()';
begin
  for item in select * from (values
    ('app_private.guard_session_chair()', 'public.is_conference_admin()'),
    ('app_private.guard_session_presentation()', 'public.is_conference_admin()'),
    ('app_private.guard_document_billing()', 'app_private.admin_registration(r.id)'),
    ('app_private.guard_registration_document()', 'app_private.admin_registration(r.id)'),
    ('public.chair_presenter_status(integer)',
      'public.is_conference_admin() and p_year is not distinct from app_private.current_edition_year()'),
    ('public.chair_announcements(integer)', 'public.is_conference_admin()'),
    ('public.chair_announcement_preview(text)', 'public.is_conference_admin()'),
    ('public.chair_announcement_save(uuid,text,text,text)', 'announcement'),
    ('public.chair_announcement_test(uuid)', 'announcement'),
    ('public.chair_announcement_confirm(uuid,integer)', 'announcement'),
    ('public.chair_announcement_cancel(uuid)', 'announcement')
  ) as allowlist(signature, permission)
  loop
    definition := pg_get_functiondef(item.signature::regprocedure);
    if strpos(definition, guard) = 0 then raise exception 'Missing chair guard in %', item.signature; end if;
    if item.permission = 'announcement' then
      item.permission := 'public.is_conference_admin() and (p_id is null or exists (
        select 1 from app_private.announcements m
        where m.id = p_id and m.edition_year = app_private.current_edition_year()))';
    end if;
    execute replace(definition, guard, '(' || guard || ' or (' || item.permission || '))');
  end loop;

  -- Only the billing branch needs delegation. Registration changes still go
  -- through the existing registration desk and its state-transition checks.
  definition := pg_get_functiondef('app_private.revoke_changed_registration_documents()'::regprocedure);
  if strpos(definition, 'if not app_private.is_chair() then') = 0 then raise exception 'Missing billing guard'; end if;
  execute replace(definition, 'if not app_private.is_chair() then',
    'if not (app_private.is_chair() or app_private.admin_registration(new.registration_id)) then');
end; $guards$;
