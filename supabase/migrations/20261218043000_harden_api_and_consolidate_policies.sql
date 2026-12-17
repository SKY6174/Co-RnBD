-- Keep existing public function OIDs (including policy dependencies) and signatures.
-- Only the three token/code endpoints accept anonymous requests in production.
set local lock_timeout = '2s';
set local search_path = pg_catalog;

do $isolate_rpc$
declare
  signature text;
  f pg_proc%rowtype;
  impl text;
  call_args text;
  allow_anon boolean;
begin
  foreach signature in array array[
    'public.activate_conference_edition(integer)',
    'public.admin_contacts(uuid[],text)',
    'public.admin_paper_overview()',
    'public.chair_announcement_cancel(uuid)',
    'public.chair_announcement_confirm(uuid,integer)',
    'public.chair_announcement_preview(text)',
    'public.chair_announcement_save(uuid,text,text,text)',
    'public.chair_announcement_test(uuid)',
    'public.chair_announcements(integer)',
    'public.chair_grant_staff(integer,text,text,timestamp with time zone)',
    'public.chair_link_committee(uuid,text)',
    'public.chair_list_committee(integer)',
    'public.chair_list_staff(integer)',
    'public.chair_presenter_status(integer)',
    'public.chair_revoke_staff(uuid)',
    'public.chair_staff_access_log(integer,integer)',
    'public.checkin_chair_attendees(uuid)',
    'public.checkin_point_delete(integer,uuid)',
    'public.checkin_point_save_for_session(integer,uuid,text,text,boolean,timestamp with time zone,timestamp with time zone,uuid)',
    'public.checkin_point_save(integer,uuid,text,text,boolean,timestamp with time zone,timestamp with time zone)',
    'public.checkin_points_list(integer)',
    'public.checkin_scan(uuid,text)',
    'public.checkin_session_attendees(integer,uuid)',
    'public.checkin_session_summary(integer)',
    'public.checkin_summary(integer)',
    'public.committee_dashboard(integer)',
    'public.committee_my_access(integer)',
    'public.create_conference_edition(integer)',
    'public.is_conference_admin()',
    'public.issue_registration_document(uuid,text)',
    'public.my_checkin_pass()',
    'public.my_re_review_ids()',
    'public.presenter_registration_eligible(integer)',
    'public.record_email_feedback(text,text,jsonb)',
    'public.registration_desk_list(integer)',
    'public.registration_desk_update(uuid,text)',
    'public.revoke_registration_document(uuid,text)',
    'public.set_marketing_consent(boolean,text)',
    'public.staff_list_committee(integer)',
    'public.staff_list_members(integer)',
    'public.staff_list_registrations(integer)',
    'public.staff_list_reviewers(integer)',
    'public.staff_list_session_chairs(integer)',
    'public.staff_list_submissions(integer)',
    'public.staff_my_access(integer)',
    'public.staff_my_sessions(integer)',
    'public.unsubscribe_marketing(uuid)',
    'public.verify_registration_document(text)',
    'public.withdraw_paper(uuid,text)'
  ] loop
    select * into strict f from pg_proc where oid = signature::regprocedure;
    allow_anon := f.proname in ('record_email_feedback', 'unsubscribe_marketing', 'verify_registration_document');
    if not f.prosecdef or f.proowner <> 'postgres'::regrole
       or f.proconfig is distinct from array['search_path=""']
       or f.provolatile not in ('s', 'v') or f.proisstrict or f.provariadic <> 0
       or not has_function_privilege('authenticated', f.oid, 'execute')
       or (allow_anon and not has_function_privilege('anon', f.oid, 'execute')) then
      raise exception 'Unexpected RPC definition for %', signature;
    end if;

    -- Copy the reviewed body verbatim, preserving its owner checks and empty search path.
    -- CREATE (without REPLACE) fails if the private name is already taken.
    impl := 'rpc_' || f.proname;
    execute regexp_replace(pg_get_functiondef(f.oid),
      '^CREATE OR REPLACE FUNCTION public[.]', 'CREATE FUNCTION app_private.rpc_');
    execute format('revoke all on function app_private.%I(%s) from public, anon, authenticated, service_role',
      impl, pg_get_function_identity_arguments(f.oid));
    execute format('grant execute on function app_private.%I(%s) to authenticated%s',
      impl, pg_get_function_identity_arguments(f.oid), case when allow_anon then ', anon' else '' end);

    -- SQL-standard bodies bind to the private OID at creation. No runtime dynamic SQL.
    select coalesce(string_agg('$' || n, ', ' order by n), '') into call_args
      from generate_series(1, f.pronargs) n;
    execute format($wrapper$
      create or replace function public.%I(%s) returns %s
      language sql %s security invoker set search_path = ''
      begin atomic
        select %sapp_private.%I(%s);
      end
    $wrapper$, f.proname, pg_get_function_arguments(f.oid), pg_get_function_result(f.oid),
      case f.provolatile when 's' then 'stable' else 'volatile' end,
      case when f.proretset then '* from ' else '' end, impl, call_args);

    -- Fresh local stacks can have broader default grants than the hosted database.
    execute format('revoke execute on function %s from public, service_role%s',
      f.oid::regprocedure, case when allow_anon then '' else ', anon' end);
  end loop;
end
$isolate_rpc$;

-- One permissive policy per authenticated command. Anonymous read predicates stay separate.
-- UPDATE without a different check reuses USING for the new row, as PostgreSQL specifies.
-- attendee_registrations
drop policy registrations_read on public.attendee_registrations;
drop policy admin_registrations on public.attendee_registrations;
create policy attendee_registrations_select on public.attendee_registrations
  for select to authenticated
  using (
    ((user_id = (select auth.uid())) OR (select app_private.is_chair()))
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );

-- conference_settings
drop policy settings_chair on public.conference_settings;
drop policy admin_settings on public.conference_settings;
create policy conference_settings_update on public.conference_settings
  for update to authenticated
  using (
    ((select app_private.is_chair()) AND (edition_year = (select app_private.current_edition_year())))
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );

-- document_issuers
drop policy issuers_insert on public.document_issuers;
drop policy admin_issuer_insert on public.document_issuers;
drop policy issuers_update on public.document_issuers;
drop policy admin_issuer_update on public.document_issuers;
create policy document_issuers_insert on public.document_issuers
  for insert to authenticated
  with check (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );
create policy document_issuers_update on public.document_issuers
  for update to authenticated
  using (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );

-- papers
drop policy papers_editor_read on public.papers;
drop policy papers_read on public.papers;
drop policy papers_review_managers_read on public.papers;
create policy papers_select on public.papers
  for select to authenticated
  using (
    app_private.is_paper_editor(id)
    OR ((owner_id = (select auth.uid())) OR (select app_private.is_chair()) OR app_private.has_active_review(id))
    OR app_private.can_manage_paper_reviews(id)
  );

-- program_session_speakers
alter policy session_speakers_read on public.program_session_speakers to anon;
drop policy admin_session_speakers on public.program_session_speakers;
drop policy session_speakers_insert on public.program_session_speakers;
drop policy session_speakers_update on public.program_session_speakers;
drop policy session_speakers_delete on public.program_session_speakers;
create policy program_session_speakers_select on public.program_session_speakers
  for select to authenticated
  using (
    ((select app_private.is_chair()) OR ((EXISTS (select 1
       from public.program_sessions s
      where ((s.id = program_session_speakers.session_id) AND s.is_published))) AND (EXISTS (select 1
       from public.program_speakers p
      where ((p.id = program_session_speakers.speaker_id) AND p.is_published)))))
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from (public.program_sessions s
         join public.program_speakers p ON ((p.edition_year = s.edition_year)))
      where ((s.id = program_session_speakers.session_id) AND (p.id = program_session_speakers.speaker_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );
create policy program_session_speakers_insert on public.program_session_speakers
  for insert to authenticated
  with check (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from (public.program_sessions s
         join public.program_speakers p ON ((p.edition_year = s.edition_year)))
      where ((s.id = program_session_speakers.session_id) AND (p.id = program_session_speakers.speaker_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );
create policy program_session_speakers_update on public.program_session_speakers
  for update to authenticated
  using (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from (public.program_sessions s
         join public.program_speakers p ON ((p.edition_year = s.edition_year)))
      where ((s.id = program_session_speakers.session_id) AND (p.id = program_session_speakers.speaker_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );
create policy program_session_speakers_delete on public.program_session_speakers
  for delete to authenticated
  using (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from (public.program_sessions s
         join public.program_speakers p ON ((p.edition_year = s.edition_year)))
      where ((s.id = program_session_speakers.session_id) AND (p.id = program_session_speakers.speaker_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );

-- program_sessions
drop policy assigned_chairs_read_sessions on public.program_sessions;
alter policy sessions_read on public.program_sessions to anon;
drop policy admin_sessions on public.program_sessions;
drop policy sessions_insert on public.program_sessions;
drop policy sessions_update on public.program_sessions;
drop policy sessions_delete on public.program_sessions;
create policy program_sessions_select on public.program_sessions
  for select to authenticated
  using (
    app_private.is_session_chair(id)
    OR ((select app_private.is_chair()) OR (is_published AND (EXISTS (select 1
       from public.conference_editions e
      where ((e.year = program_sessions.edition_year) AND ((e.status = 'current'::text) OR ((e.status = 'archived'::text) AND e.archive_published)))))))
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );
create policy program_sessions_insert on public.program_sessions
  for insert to authenticated
  with check (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );
create policy program_sessions_update on public.program_sessions
  for update to authenticated
  using (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );
create policy program_sessions_delete on public.program_sessions
  for delete to authenticated
  using (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );

-- program_speakers
alter policy speakers_read on public.program_speakers to anon;
drop policy admin_speakers on public.program_speakers;
drop policy speakers_insert on public.program_speakers;
drop policy speakers_update on public.program_speakers;
drop policy speakers_delete on public.program_speakers;
create policy program_speakers_select on public.program_speakers
  for select to authenticated
  using (
    ((select app_private.is_chair()) OR (is_published AND (EXISTS (select 1
       from public.conference_editions e
      where ((e.year = program_speakers.edition_year) AND ((e.status = 'current'::text) OR ((e.status = 'archived'::text) AND e.archive_published)))))))
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );
create policy program_speakers_insert on public.program_speakers
  for insert to authenticated
  with check (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );
create policy program_speakers_update on public.program_speakers
  for update to authenticated
  using (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );
create policy program_speakers_delete on public.program_speakers
  for delete to authenticated
  using (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (edition_year = (select app_private.current_edition_year())))
  );

-- registration_billing
drop policy billing_read on public.registration_billing;
drop policy admin_billing_read on public.registration_billing;
drop policy billing_insert on public.registration_billing;
drop policy admin_billing_insert on public.registration_billing;
drop policy billing_update on public.registration_billing;
drop policy admin_billing_update on public.registration_billing;
create policy registration_billing_select on public.registration_billing
  for select to authenticated
  using (
    ((select app_private.is_chair()) OR (EXISTS (select 1
       from public.attendee_registrations r
      where ((r.id = registration_billing.registration_id) AND (r.user_id = (select auth.uid()))))))
    OR app_private.admin_registration(registration_id)
  );
create policy registration_billing_insert on public.registration_billing
  for insert to authenticated
  with check (
    (select app_private.is_chair())
    OR app_private.admin_registration(registration_id)
  );
create policy registration_billing_update on public.registration_billing
  for update to authenticated
  using (
    (select app_private.is_chair())
    OR app_private.admin_registration(registration_id)
  );

-- registration_documents
drop policy documents_read on public.registration_documents;
drop policy admin_documents on public.registration_documents;
create policy registration_documents_select on public.registration_documents
  for select to authenticated
  using (
    ((select app_private.is_chair()) OR (EXISTS (select 1
       from public.attendee_registrations r
      where ((r.id = registration_documents.registration_id) AND (r.user_id = (select auth.uid()))))))
    OR app_private.admin_registration(registration_id)
  );

-- reviews
drop policy reviews_editor_read on public.reviews;
drop policy reviews_read on public.reviews;
drop policy reviews_review_managers_read on public.reviews;
drop policy reviews_chair_revoke on public.reviews;
drop policy reviews_reviewer_update on public.reviews;
create policy reviews_select on public.reviews
  for select to authenticated
  using (
    app_private.is_paper_editor(paper_id)
    OR ((reviewer_id = (select auth.uid())) OR (select app_private.is_chair()))
    OR app_private.can_manage_paper_reviews(paper_id)
  );
create policy reviews_update on public.reviews
  for update to authenticated
  using (
    (select app_private.is_chair())
    OR ((reviewer_id = (select auth.uid())) AND (review_state <> 'declined'::text) AND (EXISTS (select 1
       from public.papers p
      where ((p.id = reviews.paper_id) AND (p.status = 'under_review'::text)))))
  )
  with check (
    ((select app_private.is_chair()) AND (revoked_at IS NOT NULL))
    OR ((reviewer_id = (select auth.uid())) AND (revoked_at IS NULL))
  );

-- session_chairs
drop policy session_chairs_read on public.session_chairs;
drop policy admin_session_chairs on public.session_chairs;
drop policy session_chairs_insert on public.session_chairs;
drop policy session_chairs_update on public.session_chairs;
drop policy session_chairs_delete on public.session_chairs;
create policy session_chairs_select on public.session_chairs
  for select to authenticated
  using (
    (app_private.is_session_chair(session_id) OR (select app_private.is_chair()))
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from public.program_sessions s
      where ((s.id = session_chairs.session_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );
create policy session_chairs_insert on public.session_chairs
  for insert to authenticated
  with check (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from public.program_sessions s
      where ((s.id = session_chairs.session_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );
create policy session_chairs_update on public.session_chairs
  for update to authenticated
  using (
    (app_private.is_session_chair(session_id) OR (select app_private.is_chair()))
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from public.program_sessions s
      where ((s.id = session_chairs.session_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );
create policy session_chairs_delete on public.session_chairs
  for delete to authenticated
  using (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from public.program_sessions s
      where ((s.id = session_chairs.session_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );

-- session_presentations
drop policy session_presentations_read on public.session_presentations;
drop policy admin_presentations on public.session_presentations;
drop policy session_presentations_insert on public.session_presentations;
drop policy session_presentations_update on public.session_presentations;
drop policy session_presentations_delete on public.session_presentations;
create policy session_presentations_select on public.session_presentations
  for select to authenticated
  using (
    ((select app_private.is_chair()) OR app_private.is_session_chair(session_id))
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from public.program_sessions s
      where ((s.id = session_presentations.session_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );
create policy session_presentations_insert on public.session_presentations
  for insert to authenticated
  with check (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from public.program_sessions s
      where ((s.id = session_presentations.session_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );
create policy session_presentations_update on public.session_presentations
  for update to authenticated
  using (
    ((select app_private.is_chair()) OR app_private.is_session_chair(session_id))
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from public.program_sessions s
      where ((s.id = session_presentations.session_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );
create policy session_presentations_delete on public.session_presentations
  for delete to authenticated
  using (
    (select app_private.is_chair())
    OR ((select public.is_conference_admin()) AND (EXISTS (select 1
       from public.program_sessions s
      where ((s.id = session_presentations.session_id) AND (s.edition_year = (select app_private.current_edition_year()))))))
  );

-- Defense in depth for owner-only records. No browser role receives a table grant.
alter table app_private.certificate_counters enable row level security;
do $deny_direct$
declare
  relation regclass;
begin
  foreach relation in array array[
    'app_private.announcements'::regclass,
    'app_private.attendee_passes'::regclass,
    'app_private.certificate_counters'::regclass,
    'app_private.checkin_points'::regclass,
    'app_private.checkin_scans'::regclass,
    'app_private.committee_roster'::regclass,
    'app_private.conference_staff'::regclass,
    'app_private.edition_purge_context'::regclass,
    'app_private.email_feedback_events'::regclass,
    'app_private.email_suppressions'::regclass,
    'app_private.financial_record_archive'::regclass,
    'app_private.marketing_consent_events'::regclass,
    'app_private.proceedings_archive'::regclass,
    'app_private.registration_desk_actions'::regclass,
    'app_private.registration_purge_context'::regclass,
    'app_private.review_email_config'::regclass,
    'app_private.review_email_outbox'::regclass,
    'app_private.staff_access_log'::regclass
  ] loop
    if exists (select 1 from pg_policy where polrelid = relation)
       or not (select relrowsecurity from pg_class where oid = relation) then
      raise exception 'Unexpected private access policy on %', relation;
    end if;
    execute format('create policy deny_direct_access on %s as restrictive for all to public using (false) with check (false)', relation);
  end loop;
end
$deny_direct$;

notify pgrst, 'reload schema';
