-- LOCAL disposable DB only. Roll back all rows, including any outbound pg_net work.
begin;
do $$
begin
  if exists (select 1 from auth.users where email not like '%@example.test') then
    raise exception 'Refusing to run: non-synthetic accounts present';
  end if;
end $$;

do $$
declare chair uuid := gen_random_uuid(); author uuid := gen_random_uuid();
  r1 uuid := gen_random_uuid(); r2 uuid := gen_random_uuid(); r3 uuid := gen_random_uuid();
  paper uuid := gen_random_uuid(); path text; first_id uuid; second_id uuid;
begin
  insert into auth.users (id, email, aud, role, email_confirmed_at, raw_user_meta_data)
  select id, email, 'authenticated', 'authenticated', now(), '{}' from (values
    (chair, 'due-chair@example.test'), (author, 'due-author@example.test'),
    (r1, 'due-r1@example.test'), (r2, 'due-r2@example.test'), (r3, 'due-r3@example.test')) v(id, email);
  update public.profiles set full_name = '합성 사용자', affiliation = '로컬 검증 기관', expertise_tracks = array['master_eng']
    where user_id in (chair, author, r1, r2, r3);
  insert into public.staff_roles (user_id, role) values (chair, 'chair');
  perform pg_advisory_xact_lock(6182741301);
  update app_private.review_email_config set enabled=false;
  update public.conference_settings set submissions_open = true, submission_deadline = null, revision_deadline = null,
    reviews_open = true, review_deadline = now() + interval '72 hours', re_review_deadline = now() + interval '1 day'
    where edition_year = 2026;

  perform set_config('request.jwt.claim.sub', author::text, true);
  insert into public.papers (id, owner_id, title, abstract, track, paper_type, preferred_presentation, edition_year, contact_name, contact_email)
    values (paper, author, 'LOCAL RE-REVIEW FIXTURE', 'Synthetic re-review deadline fixture only.', 'master_eng', 'research', 'oral', 2026,
      'Author', 'due-author@example.test');
  insert into public.paper_authors (paper_id, sort_order, full_name, affiliation, email) values (paper, 1, 'Author', 'Local', 'due-author@example.test');
  path := author::text || '/' || paper::text || '/submission/fixture.pdf';
  insert into storage.objects (bucket_id, name, owner_id, metadata) values ('paper-pdfs', path, author::text, '{"mimetype":"application/pdf","size":100}');
  insert into public.paper_files (paper_id, storage_path, original_name, version, uploaded_by, file_stage) values (paper, path, 'fixture.pdf', 1, author, 'submission');
  update public.papers set status = 'submitted' where id = paper;
  perform set_config('request.jwt.claim.sub', chair::text, true);
  insert into public.review_committee (edition_year, track, committee_role, display_name, email)
  select fixture.edition_year, fixture.track, 'reviewer', split_part(u.email, '@', 1), lower(u.email)
  from public.papers fixture cross join auth.users u where fixture.id = paper and u.id in (r1, r2, r3)
  on conflict (edition_year, track, email, committee_role) do nothing;
  perform public.chair_assign_reviewer(paper, r1, null, '');
  perform public.chair_assign_reviewer(paper, r2, null, '');
  select id into strict first_id from public.reviews where paper_id=paper and reviewer_id=r1;
  select id into strict second_id from public.reviews where paper_id=paper and reviewer_id=r2;
  assert (select (payload->>'reviewDeadline')::timestamptz = now()+interval '72 hours'
    and payload->>'reviewId' = first_id::text from app_private.review_email_outbox where review_id=first_id);
  assert not has_function_privilege('authenticated','app_private.enqueue_review_reminders()','execute');
  assert not has_table_privilege('authenticated','app_private.due_review_reminders','select');
  perform set_config('request.jwt.claim.sub', r1::text, true);
  update public.reviews set review_state='draft',comments='합성 임시저장 의견' where id=first_id;
  perform app_private.enqueue_review_reminders();
  perform app_private.enqueue_review_reminders();
  assert (select count(*)=2 from app_private.review_email_outbox where paper_id=paper and kind='review_reminder'
    and payload->>'reminderDays'='3' and not (payload ? 'cc') and payload->>'replyTo'='chair@co-rnbd.org'
    and payload->>'reReview'='false' and status='queued');
  raise notice 'PASS assigned and draft, D-3 exact time, no copies, duplicate run';

  update public.reviews set review_state='submitted', recommendation='accept', conflict_confirmed=true,
    comments='연구의 근거가 충분하므로 채택을 권고합니다.' where id=first_id;
  assert not exists (select 1 from app_private.due_review_reminders where review_id=first_id);
  perform set_config('request.jwt.claim.sub', chair::text, true);
  update public.conference_settings set reviews_open=false where edition_year=2026;
  assert not exists (select 1 from app_private.due_review_reminders where paper_id=paper);
  update public.conference_settings set reviews_open=true, review_deadline=null where edition_year=2026;
  assert not exists (select 1 from app_private.due_review_reminders where paper_id=paper);
  update public.conference_settings set review_deadline=now()+interval '23 hours' where edition_year=2026;
  assert not exists (select 1 from app_private.due_review_reminders where paper_id=paper);
  update public.conference_settings set review_deadline=now()+interval '24 hours 2 minutes' where edition_year=2026;
  assert not exists (select 1 from app_private.due_review_reminders where paper_id=paper);
  update public.conference_settings set review_deadline=now()+interval '24 hours' where edition_year=2026;
  perform app_private.enqueue_review_reminders();
  assert (select count(*)=1 and bool_and(review_id=second_id) from app_private.review_email_outbox
    where paper_id=paper and kind='review_reminder' and payload->>'reminderDays'='1');
  raise notice 'PASS submitted reviewer skipped, no deadline, closed, late, early, D-1';

  -- Send the synthetic queued work only into a transaction that will be rolled back.
  -- A reminder that was valid at enqueue must become ineligible at dispatch.
  update app_private.review_email_outbox set status='cancelled' where status in ('queued','retry')
    and (paper_id is distinct from paper or kind<>'review_reminder');
  if not exists(select 1 from vault.decrypted_secrets where name='review_email_webhook_token') then
    perform vault.create_secret(repeat('x',48),'review_email_webhook_token');
  end if;
  update app_private.review_email_config set enabled=true,endpoint='http://127.0.0.1:1/mock';
  begin
    delete from app_private.review_email_outbox where paper_id=paper and kind='review_reminder';
    perform app_private.process_review_email_queue();
    assert (select count(*)=1 from app_private.review_email_outbox where paper_id=paper
      and kind='review_reminder' and review_id=second_id and status='sending' and request_id is not null);
    raise exception using errcode='ZX001', message='Discard local pg_net request';
  exception when sqlstate 'ZX001' then
    raise notice 'PASS minute worker creates and dispatches only eligible reminders';
  end;
  perform set_config('request.jwt.claim.sub',r2::text,true);
  update public.reviews set review_state='declined',decline_reason='이해관계 거절 테스트' where id=second_id;
  perform app_private.process_review_email_queue();
  perform app_private.process_review_email_queue();
  assert (select count(*)=3 from app_private.review_email_outbox where paper_id=paper and kind='review_reminder'
    and status='cancelled' and last_error='reminder_obsolete' and attempts=0);
  raise notice 'PASS dispatch rechecks submission, decline and deadline change';
end $$;
rollback;
