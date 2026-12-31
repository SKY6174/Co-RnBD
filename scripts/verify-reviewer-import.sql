-- Disposable local Supabase only. Run with psql -U postgres -v ON_ERROR_STOP=1.
begin;
set local plpgsql.check_asserts = on;
do $test$
declare
  chair uuid := gen_random_uuid();
  deputy uuid := gen_random_uuid();
  academic uuid := gen_random_uuid();
  desk uuid := gen_random_uuid();
  editor uuid := gen_random_uuid();
  member uuid := gen_random_uuid();
  actor uuid;
  request jsonb := '{"display_name":"신규 위원","email":"new-import@example.test",
    "tracks":["master_eng","master_sci"],"specialties":["재료","설계"],"active":true}';
  candidate jsonb := request || '{"email":"candidate-import@example.test","tracks":["industry_joint"]}';
  batch jsonb;
  bad jsonb;
  snapshot jsonb;
  result jsonb;
begin
  if exists (select 1 from auth.users where email is null or email not like '%@example.test') then
    raise exception 'Refusing to run on a non-synthetic database';
  end if;
  assert app_private.current_edition_year() = 2026;
  assert not has_function_privilege('anon','public.import_pool_reviewers(integer,jsonb)','execute');
  assert not (select prosecdef from pg_proc where oid='public.import_pool_reviewers(integer,jsonb)'::regprocedure);
  insert into auth.users (id,email,aud,role,email_confirmed_at)
    select id, name || '-import@example.test', 'authenticated','authenticated',now()
    from (values (chair,'chair'),(deputy,'deputy'),(academic,'academic'),(desk,'desk'),
      (editor,'editor'),(member,'new')) as accounts(id,name);
  insert into public.staff_roles(user_id,role,is_super_admin) values (chair,'chair',true);
  perform set_config('request.jwt.claim.sub',chair::text,true);
  insert into app_private.conference_staff(edition_year,user_id,staff_role,expires_at,is_admin,granted_by)
    values (2026,deputy,'co_chair',now()+interval '1 day',false,chair),
      (2026,academic,'program_chair',now()+interval '1 day',false,chair),
      (2026,desk,'secretariat',now()+interval '1 day',true,chair);
  insert into public.review_committee(edition_year,track,committee_role,email,display_name,active)
    values (2026,'convergence_etc','associate_editor','editor-import@example.test','판정 담당',true),
      (2026,'industry_joint','reviewer','inactive-import@example.test','기존 위원',false);
  select jsonb_agg(to_jsonb(c) order by c.id) into snapshot from public.review_committee c
    where c.edition_year=2026 and c.email in ('editor-import@example.test','inactive-import@example.test');

  set local role authenticated;
  foreach actor in array array[member,desk,editor] loop
    perform set_config('request.jwt.claim.sub',actor::text,true);
    begin
      perform public.import_pool_reviewers(2026,jsonb_build_array(request));
      raise exception 'Member, secretariat admin or editor could import';
    exception when insufficient_privilege then null; end;
  end loop;
  assert public.review_desk_role()='associate_editor';
  perform set_config('request.jwt.claim.sub',chair::text,true);
  begin
    perform public.import_pool_reviewers(2027,jsonb_build_array(request));
    raise exception 'Chair imported into a different edition';
  exception when insufficient_privilege then null; end;

  -- Invalid entries must not leave an earlier valid row behind.
  for bad in select payload from (values
    ('[]'::jsonb), ('{}'::jsonb), ((select jsonb_agg(request) from generate_series(1,501))),
    (jsonb_build_array(request,candidate || '{"tracks":["education"]}')),
    (jsonb_build_array(request,candidate || '{"committee_role":"associate_editor"}')),
    (jsonb_build_array(request,candidate || '{"active":"true"}')),
    (jsonb_build_array(request,candidate - 'specialties')),
    (jsonb_build_array(request,candidate || jsonb_build_object('specialties',array[repeat('가',41)])))
  ) as cases(payload) loop
    begin
      perform public.import_pool_reviewers(2026,bad);
      raise exception 'Invalid batch accepted';
    exception when invalid_parameter_value then null; end;
    assert not exists (select 1 from public.review_committee where edition_year=2026
      and email in ('new-import@example.test','candidate-import@example.test'));
  end loop;

  batch := jsonb_build_array(request,
    candidate || '{"email":" NEW-IMPORT@example.test ","display_name":"중복","active":false}',
    request || '{"email":"editor-import@example.test"}',
    request || '{"email":"inactive-import@example.test"}',
    candidate || '{"active":false,"specialties":[]}');
  result := public.import_pool_reviewers(2026,batch);
  assert result='{"added":2,"skipped":3}'::jsonb, result::text;
  assert (select array_agg(track order by track) = array['master_eng','master_sci']
    from public.review_committee where edition_year=2026 and email='new-import@example.test'
    and committee_role='reviewer' and display_name='신규 위원' and active and user_id=member
    and specialties::text[]=array['재료','설계']);
  assert (select count(*)=1 from public.review_committee where edition_year=2026
    and email='candidate-import@example.test' and not active and user_id is null and committee_role='reviewer');
  result := public.import_pool_reviewers(2026,batch);
  assert result='{"added":0,"skipped":5}'::jsonb, result::text;
  assert (select count(*)=3 from public.review_committee where edition_year=2026
    and email in ('new-import@example.test','candidate-import@example.test'));
  assert (select jsonb_agg(to_jsonb(c) order by c.id)=snapshot from public.review_committee c
    where c.edition_year=2026 and c.email in ('editor-import@example.test','inactive-import@example.test'));

  foreach actor in array array[deputy,academic] loop
    perform set_config('request.jwt.claim.sub',actor::text,true);
    result := public.import_pool_reviewers(2026,jsonb_build_array(candidate ||
      jsonb_build_object('email',public.review_desk_role() || '-import@example.test')));
    assert result='{"added":1,"skipped":0}'::jsonb, result::text;
  end loop;
  reset role;
  assert not exists (select 1 from auth.users where email='candidate-import@example.test');
  raise notice 'PASS reviewer imports, RLS, rollback, identity binding and duplicate preservation';
end $test$;
rollback;
