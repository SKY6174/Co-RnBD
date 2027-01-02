-- LOCAL disposable database only. Synthetic @example.test rows; everything rolls back.
-- docker exec -i <local db container> psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q < scripts/verify-paper-receipt-numbers.sql
begin;
do $$
begin
  if exists (select 1 from auth.users where email not like '%@example.test') then
    raise exception 'Refusing to run: non-synthetic accounts present';
  end if;
end $$;
create temp table fx (k text primary key, v uuid) on commit drop;
grant select on fx to authenticated;

do $$
declare chair uuid := gen_random_uuid(); author uuid := gen_random_uuid(); p uuid; k text; path text;
begin
  insert into auth.users (id, email, aud, role, email_confirmed_at, raw_user_meta_data) values
    (chair, 'rn-chair@example.test', 'authenticated', 'authenticated', now(), '{}'),
    (author, 'rn-author@example.test', 'authenticated', 'authenticated', now(), '{}');
  update public.profiles set full_name = '합성 사용자', affiliation = '로컬 검증 기관' where user_id in (chair, author);
  insert into public.staff_roles (user_id, role) values (chair, 'chair');
  update public.conference_settings set submissions_open = true, submission_deadline = null where edition_year = 2026;
  insert into fx values ('chair', chair), ('author', author);
  perform set_config('request.jwt.claim.sub', author::text, true);
  foreach k in array array['a', 'b', 'c', 'd', 'draft'] loop
    p := gen_random_uuid();
    insert into public.papers (id, owner_id, title, abstract, track, paper_type, preferred_presentation, edition_year, contact_name, contact_email)
      values (p, author, 'LOCAL RECEIPT ' || k, 'Synthetic receipt number fixture only.', 'master_eng', 'research', 'oral', 2026, 'Author', 'rn-author@example.test');
    insert into public.paper_authors (paper_id, sort_order, full_name, affiliation, email) values (p, 1, 'Author', 'Local', 'rn-author@example.test');
    path := author::text || '/' || p::text || '/fixture.pdf';
    insert into storage.objects (bucket_id, name, owner_id, metadata) values ('paper-pdfs', path, author::text, '{"mimetype":"application/pdf","size":100}');
    insert into public.paper_files (paper_id, storage_path, original_name, version, uploaded_by, file_stage) values (p, path, 'fixture.pdf', 1, author, 'submission');
    insert into fx values (k, p);
  end loop;
end $$;

do $$
declare base integer := coalesce((select last_no from app_private.paper_receipt_counters where edition_year = 2026), 0);
  a uuid := (select v from fx where k = 'a'); b uuid := (select v from fx where k = 'b');
  c uuid := (select v from fx where k = 'c'); d uuid := (select v from fx where k = 'd');
  draft uuid := (select v from fx where k = 'draft'); author uuid := (select v from fx where k = 'author');
  chair uuid := (select v from fx where k = 'chair'); forged uuid := gen_random_uuid(); path text;
begin
  assert not exists (select 1 from public.papers where id in (a, b, c, d, draft) and receipt_no is not null), 'A draft was numbered';
  update public.papers set status = 'submitted' where id = b;
  update public.papers set status = 'submitted' where id = a;
  assert (select receipt_no from public.papers where id = b) = base + 1
    and (select receipt_no from public.papers where id = a) = base + 2, 'Not in submission order';
  raise notice 'PASS: drafts have no number; submissions are numbered in order';

  -- Reach 'revision' directly; the two-reviewer decision flow has its own checks.
  alter table public.papers disable trigger user;
  update public.papers set status = 'revision', decision_note = '수정 요청',
    decided_at = now(), decision_published_at = now() where id = b;
  alter table public.papers enable trigger user;
  perform set_config('request.jwt.claim.sub', author::text, true);
  path := author::text || '/' || b::text || '/v2.pdf';
  -- One transaction has one now(); date the revised upload after the decision.
  insert into storage.objects (bucket_id, name, owner_id, metadata, created_at)
    values ('paper-pdfs', path, author::text, '{"mimetype":"application/pdf","size":100}', now() + interval '1 minute');
  insert into public.paper_files (paper_id, storage_path, original_name, version, uploaded_by, file_stage)
    values (b, path, 'v2.pdf', 2, author, 'submission');
  update public.papers set status = 'submitted' where id = b;
  assert (select status from public.papers where id = b) in ('submitted', 'under_review'), 'Resubmission did not happen';
  assert (select receipt_no from public.papers where id = b) = base + 1, 'Resubmission changed the number';
  perform public.withdraw_paper(a, '');
  assert (select receipt_no from public.papers where id = a) = base + 2, 'Withdrawal changed the number';
  raise notice 'PASS: resubmission and withdrawal keep the number';

  update public.papers set receipt_no = 999 where id = draft;
  assert (select receipt_no from public.papers where id = draft) is null, 'An author numbered a draft';
  insert into public.papers (id, owner_id, title, abstract, track, paper_type, preferred_presentation, edition_year, contact_name, contact_email, receipt_no)
    values (forged, author, 'LOCAL FORGED', 'Synthetic receipt number fixture only.', 'master_eng', 'research', 'oral', 2026, 'Author', 'rn-author@example.test', 1);
  assert (select receipt_no from public.papers where id = forged) is null, 'An insert supplied a number';
  perform set_config('request.jwt.claim.sub', chair::text, true);
  update public.papers set receipt_no = 999 where id = b;
  assert (select receipt_no from public.papers where id = b) = base + 1, 'The chair changed a number';
  raise notice 'PASS: no client role can set or change a number';

  perform set_config('request.jwt.claim.sub', author::text, true);
  update public.papers set status = 'submitted' where id = c;
  assert (select receipt_no from public.papers where id = c) = base + 3, 'Third submission misnumbered';
  -- Remove only this synthetic paper, child rows first.
  delete from public.paper_files where paper_id = c;
  delete from public.paper_authors where paper_id = c;
  delete from public.papers where id = c;
  assert not exists (select 1 from public.papers where id = c), 'Fixture not removed';
  update public.papers set status = 'submitted' where id = d;
  assert (select receipt_no from public.papers where id = d) = base + 4, 'A deleted number was reused';
  raise notice 'PASS: a deleted number is not reused';
end $$;

set local role authenticated;
do $$
declare denied boolean := false;
begin
  perform set_config('request.jwt.claim.sub', (select v from fx where k = 'author')::text, true);
  begin perform 1 from app_private.paper_receipt_counters; exception when insufficient_privilege then denied := true; end;
  assert denied, 'Counter table is readable';
  denied := false;
  begin perform * from public.staff_list_submissions(2026); exception when others then denied := sqlerrm = 'Staff list access required'; end;
  assert denied, 'An author read the staff list';
  perform set_config('request.jwt.claim.sub', (select v from fx where k = 'chair')::text, true);
  assert (select count(*) >= 3 and bool_and(s.receipt_no = p.receipt_no) from public.staff_list_submissions(2026) s
    join public.papers p on upper(left(p.id::text, 8)) = s.paper_no), 'The staff list number differs';
  raise notice 'PASS: staff list returns the stored number; authors are still refused';
end $$;
rollback;
