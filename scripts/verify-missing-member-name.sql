-- Run only against the disposable local lifecycle stack with ON_ERROR_STOP=1.
begin;
do $$
declare
  admin_id uuid := gen_random_uuid();
  chair_id uuid := gen_random_uuid();
  sec_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  actor uuid;
  reg_id uuid;
  joined timestamptz := now();
  invalid text;
  sec_email text := 'name-desk@example.test';
  member_email text := 'name-member@example.test';
begin
  if exists (select 1 from auth.users where email is null or email not like '%@example.test') then
    raise exception 'Synthetic local accounts only';
  end if;
  assert not has_function_privilege('anon','public.fill_missing_member_name(text,text,uuid,timestamptz)','execute');
  insert into auth.users(id,email,aud,role,email_confirmed_at,created_at) values
    (admin_id,'name-admin@example.test','authenticated','authenticated',now(),joined),
    (chair_id,'name-chair@example.test','authenticated','authenticated',now(),joined),
    (sec_id,sec_email,'authenticated','authenticated',now(),joined),
    (member_id,member_email,'authenticated','authenticated',now(),joined);
  insert into public.staff_roles(user_id,role,is_super_admin) values
    (admin_id,'chair',true), (chair_id,'chair',false);
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  perform public.chair_grant_staff(2026,sec_email,'secretariat');
  select id into strict reg_id from public.attendee_registrations where user_id=sec_id and staff_registered;

  set local role authenticated;
  foreach actor in array array[chair_id,sec_id,member_id] loop
    perform set_config('request.jwt.claim.sub',actor::text,true);
    begin
      perform public.fill_missing_member_name(sec_email,'권한 없음',reg_id,null);
      raise exception 'Unexpected write permission';
    exception when insufficient_privilege then
      assert sqlerrm = 'Super admin required';
    end;
  end loop;
  begin
    update public.profiles set full_name='소속 누락' where user_id=member_id;
    raise exception 'Incomplete self-service update accepted';
  exception when raise_exception then
    assert sqlerrm = 'Name and affiliation are required';
  end;
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  update public.profiles set full_name='직접 변경', affiliation='테스트' where user_id=member_id;
  assert not found, 'RLS allowed direct edit of another account';
  foreach invalid in array array[null,'',E' \t　',repeat('가',121),E'가\n나'] loop
    begin
      perform public.fill_missing_member_name(member_email,invalid,null,joined);
      raise exception 'Invalid name accepted';
    exception when invalid_parameter_value then null;
    end;
  end loop;
  begin
    perform public.fill_missing_member_name(member_email,'잘못된 대상',reg_id,null);
    raise exception 'Wrong registration accepted';
  exception when raise_exception then assert sqlerrm = 'Member name or account changed';
  end;
  begin
    perform public.fill_missing_member_name(member_email,'다른 계정',null,joined - interval '1 day');
    raise exception 'Wrong signup accepted';
  exception when raise_exception then assert sqlerrm = 'Member name or account changed';
  end;

  assert public.fill_missing_member_name(sec_email,'  김사무  ',reg_id,null) = '김사무';
  assert public.fill_missing_member_name(member_email,'이회원',null,joined) = '이회원';
  assert exists (select 1 from public.staff_list_registrations(2026)
    where email=sec_email and full_name='김사무' and affiliation='' and status='applied');
  assert exists (select 1 from public.staff_list_members(2026) where email=sec_email and full_name='김사무');
  begin
    perform public.fill_missing_member_name(sec_email,'덮어쓰기',null,joined);
    raise exception 'Overwrite accepted';
  exception when raise_exception then assert sqlerrm = 'Member name or account changed';
  end;
  perform set_config('request.jwt.claim.sub',member_id::text,true);
  update public.profiles set full_name='본인 수정',affiliation='테스트 대학' where user_id=member_id;
  assert found;
  reset role;
  assert not exists (select 1 from app_private.review_email_outbox where recipient_id in (member_id,sec_id));
  raise notice 'PASS: permissions, validation, stale identities, both lists, overwrite protection, self-service';
end $$;
rollback;
