-- Disposable local database only. Synthetic accounts and all writes roll back.
begin;
do $test$
declare
  boss uuid := gen_random_uuid(); manager uuid := gen_random_uuid(); desk uuid := gen_random_uuid();
  pending uuid := gen_random_uuid(); author_id uuid := gen_random_uuid(); reg uuid;
  test_staff_id uuid; initial_expiry timestamptz;
  sid uuid := gen_random_uuid(); speaker uuid := gen_random_uuid(); doc uuid; mail uuid; other_mail uuid;
begin
  if exists (select 1 from auth.users where email is null or email not like '%@example.test') then
    raise exception 'Refusing to run on a non-synthetic database';
  end if;
  assert app_private.current_edition_year() = 2026;
  insert into auth.users(id,email,aud,role,email_confirmed_at) values
    (boss,'delegate-boss@example.test','authenticated','authenticated',now()),
    (manager,'delegate-admin@example.test','authenticated','authenticated',now()),
    (desk,'delegate-desk@example.test','authenticated','authenticated',now()),
    (pending,'delegate-pending@example.test','authenticated','authenticated',null),
    (author_id,'delegate-author@example.test','authenticated','authenticated',now());
  insert into public.staff_roles(user_id,role,is_super_admin) values (boss,'chair',true);
  perform set_config('request.jwt.claim.sub',boss::text,true);
  update public.profiles set full_name='합성 사무국',affiliation='시험기관' where user_id=desk;
  insert into app_private.committee_roster(edition_year,staff_role,full_name,invited_email,user_id,invited_by)
    select 2026,'secretariat','합성 '||split_part(email,'@',1),email,id,boss from auth.users where id in (manager,desk,pending);
  insert into app_private.conference_staff(edition_year,user_id,staff_role,expires_at,is_admin,granted_by)
    select 2026,id,'secretariat',now()+interval '1 day',id<>desk,boss
    from auth.users where id in (manager,desk,pending);
  select id into strict reg from public.attendee_registrations where user_id=desk;
  insert into public.conference_editions(year,title,status) values (2099,'다른 연도 테스트','draft');
  insert into app_private.announcements(edition_year,segment,subject,body,created_by)
    values (2099,'registrants_active','다른 연도','다른 연도 접근 차단 확인',boss) returning id into other_mail;
  insert into public.papers(owner_id,edition_year,title,abstract,track,paper_type,preferred_presentation,
    status,contact_name,contact_email,submitted_at)
    select author_id,2026,'테스트 '||s,repeat('비공개',20),'master_eng','research','oral',s,
      '합성','delegate-author@example.test',case when s='submitted' then now() end
    from unnest(array['submitted','draft']) s;

  set local role authenticated;
  assert not public.is_conference_admin();
  assert exists(select 1 from public.chair_list_staff(2026));
  assert not has_function_privilege('anon','public.portal_access()','execute');
  assert not (select prosecdef from pg_proc where oid='public.portal_access()'::regprocedure);
  assert public.portal_access() @> jsonb_build_object('user_id',boss,'role','super_admin',
    'staff_role','chair','desk_role','chair','edition',jsonb_build_object('year',2026));
  assert exists(select 1 from jsonb_array_elements(public.permission_group_members(2026)) m
    where m->>'email'='delegate-pending@example.test' and m->>'group_key'='secretariat_1'
      and not (m->>'active')::boolean and m->>'appointment_id' is not null);
  perform set_config('request.jwt.claim.sub',manager::text,true);
  assert public.is_conference_admin() and public.review_desk_role() is null;
  assert (select staff_role from public.staff_my_access(2026))='secretariat';
  assert public.portal_access() @> jsonb_build_object('user_id',manager,'role','admin',
    'staff_role','secretariat','desk_role',null,'session_chair',false);
  assert not has_table_privilege('authenticated','app_private.conference_staff','update');
  assert not has_function_privilege('anon','public.is_conference_admin()','execute');
  assert not exists(select 1 from public.profiles where user_id=author_id);
  assert not exists(select 1 from public.papers where owner_id=author_id);
  assert (select count(*) from public.admin_paper_overview() where contact_email='delegate-author@example.test')=1;
  assert (select bool_and(receipt_no > 0) from public.admin_paper_overview());
  assert (select count(*) from public.admin_contacts(array[desk,author_id]))=1;
  assert (select user_id from public.admin_contacts(null,'delegate-author@example.test'))=author_id;
  assert (select email is null and full_name is null from public.admin_contacts(null,'delegate-author@example.test'));
  assert not exists(select 1 from public.admin_contacts(null,'delegate-%@example.test'));
  assert not exists(select 1 from public.admin_contacts(null,'delegate-pending@example.test'));
  begin
    perform public.chair_list_staff(2026);
    raise exception 'Staff permissions exposed';
  exception when raise_exception then assert sqlerrm='Chair permission required'; end;
  update public.conference_editions set title='금지된 변경' where year=2026;
  assert not found;
  update public.conference_settings set registration_open=false where edition_year=2026;
  assert found;
  perform public.chair_presenter_status(2026);
  begin
    perform public.chair_presenter_status(2099);
    raise exception 'Other edition exposed';
  exception when raise_exception then assert sqlerrm='Only the chair can view presenter status'; end;
  insert into public.program_sessions(id,title,session_type,edition_year) values(sid,'합성 세션','oral',2026);
  insert into public.program_speakers(id,full_name,edition_year) values(speaker,'합성 연사',2026);
  insert into public.program_session_speakers(session_id,speaker_id) values(sid,speaker);
  insert into public.session_chairs(session_id,user_id) values(sid,author_id);
  perform set_config('request.jwt.claim.sub',author_id::text,true);
  assert public.portal_access() @> jsonb_build_object('user_id',author_id,'role',null,'session_chair',true);
  perform set_config('request.jwt.claim.sub',manager::text,true);
  assert exists(select 1 from public.admin_contacts(array[author_id]));
  mail := public.chair_announcement_save(null,'registrants_active','합성 공지','발송하지 않는 공지 초안입니다.');
  assert exists(select 1 from public.chair_announcements() where id=mail);
  perform public.chair_announcement_cancel(mail);
  begin
    perform public.chair_announcement_cancel(other_mail);
    raise exception 'Other year announcement changed';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS operations, program, announcements and restricted access';

  perform public.registration_desk_update(reg,'confirm');
  perform public.registration_desk_update(reg,'checkin');
  assert exists(select 1 from public.attendee_registrations where id=reg and checked_in_at is not null);
  insert into public.document_issuers(edition_year,organization,representative,address,contact_email,enabled)
    values (2026,'시험기관','합성 대표','시험 주소','delegate-admin@example.test',true)
    on conflict(edition_year) do update set organization=excluded.organization,representative=excluded.representative,
      address=excluded.address,contact_email=excluded.contact_email,enabled=true;
  insert into public.registration_billing(registration_id,amount,status,verified,payment_method,paid_at)
    values(reg,100000,'paid',true,'transfer',now());
  doc := public.issue_registration_document(reg,'receipt');
  update public.document_issuers set organization='변경 기관' where edition_year=2026;
  assert exists(select 1 from public.registration_documents where id=doc and snapshot::text like '%시험기관%');
  perform public.revoke_registration_document(doc,'로컬 취소 테스트');
  doc := public.issue_registration_document(reg,'receipt');
  update public.registration_billing set amount=90000 where registration_id=reg;
  assert exists(select 1 from public.registration_documents where id=doc and state='revoked');
  begin
    insert into public.document_issuers(edition_year) values(2099);
    raise exception 'Issuer outside this year';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS registration, check-in, issuers, billing, snapshots, issue and revoke';

  perform set_config('request.jwt.claim.sub',desk::text,true);
  assert not public.is_conference_admin();
  update public.document_issuers set enabled=false where edition_year=2026;
  assert not found;
  update public.conference_settings set registration_open=false where edition_year=2026;
  assert not found;
  begin
    perform public.admin_paper_overview();
    raise exception 'Regular staff gained admin access';
  exception when insufficient_privilege then null; end;
  assert public.issue_registration_document(reg,'receipt') is not null;
  perform set_config('request.jwt.claim.sub',pending::text,true);
  assert not public.is_conference_admin();
  assert public.portal_access()->>'role' is null;
  reset role;
  update auth.users set email_confirmed_at=now() where id=pending;
  assert public.is_conference_admin();
  update auth.users set banned_until=now()+interval '1 day' where id=pending;
  assert not public.is_conference_admin();
  perform set_config('request.jwt.claim.sub',manager::text,true);
  update app_private.committee_roster set invited_email='different@example.test' where user_id=manager;
  assert not public.is_conference_admin();
  update app_private.committee_roster set invited_email='delegate-admin@example.test' where user_id=manager;
  assert public.is_conference_admin();
  update app_private.conference_staff set granted_at=now()-interval '2 days', expires_at=now()-interval '1 day'
    where user_id=manager;
  assert not public.is_conference_admin();
  update app_private.conference_staff set expires_at=now()+interval '1 day' where user_id=manager;
  assert public.is_conference_admin();
  update app_private.conference_staff set revoked_at=now(),revoked_by=boss where user_id=manager;
  assert not public.is_conference_admin();
  assert public.portal_access()->>'role' is null;
  raise notice 'PASS ordinary staff, pending verification, ban, identity and revocation';

  insert into app_private.committee_roster(edition_year,staff_role,full_name,invited_email,user_id,invited_by)
    values(2026,'co_chair','합성 슈퍼 관리자','delegate-boss@example.test',boss,boss);
  update public.profiles set full_name='신규 사무국 테스트',affiliation='격리 기관' where user_id=author_id;
  perform set_config('request.jwt.claim.sub',boss::text,true);
  assert not exists(select 1 from jsonb_array_elements(public.permission_group_members(2026)) m
    where m->>'email'='delegate-boss@example.test');
  perform public.manage_permission_member(2026,'secretariat_1','delegate-author@example.test','appoint',null);
  select id,expires_at into strict test_staff_id,initial_expiry from app_private.conference_staff
    where user_id=author_id and revoked_at is null;
  perform set_config('request.jwt.claim.sub',author_id::text,true);
  assert public.is_conference_admin();
  begin
    perform public.manage_permission_member(2026,'secretariat_1','delegate-author@example.test','remove',test_staff_id);
    raise exception 'Delegated manager changed staff';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.manage_permission_member(2026,'secretariat_1','delegate-author@example.test','switch_tier',test_staff_id);
  assert exists(select 1 from app_private.conference_staff where id=test_staff_id
    and expires_at=initial_expiry and not is_admin and revoked_at is null);
  begin
    perform public.manage_permission_member(2026,'secretariat_1','delegate-author@example.test','switch_tier',test_staff_id);
    raise exception 'Stale tier selection accepted';
  exception when raise_exception then
    if sqlerrm <> 'Appointment changed' then raise; end if;
  end;
  perform public.manage_permission_member(2026,'secretariat_2','delegate-author@example.test','remove',test_staff_id);
  assert exists(select 1 from app_private.conference_staff where id=test_staff_id and revoked_by=boss);
  raise notice 'PASS protected super administrator, new secretariat, tier eligibility, expiry, stale requests and removal';
end; $test$;
rollback;
