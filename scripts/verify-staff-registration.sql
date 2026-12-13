-- Synthetic local DB only. Check the actual signup triggers, fee records, and desk transitions.
begin;
do $$
declare
  admin_id uuid:=gen_random_uuid(); member_id uuid:=gen_random_uuid(); sec_id uuid:=gen_random_uuid();
  chair_id uuid:=gen_random_uuid(); normal_id uuid:=gen_random_uuid(); other_id uuid:=gen_random_uuid();
  session_key uuid:=gen_random_uuid(); reg uuid; saved integer; before_serial integer;
begin
  if exists(select 1 from auth.users where email not like '%@example.test') then
    raise exception 'Refusing to run on a non-synthetic database';
  end if;
  select coalesce(max(registration_serial),0) into before_serial from public.attendee_registrations where edition_year=2026;
  update app_private.review_email_config set registration_enabled=true;
  insert into auth.users(id,email,aud,role,email_confirmed_at) values
    (admin_id,'waiver-admin@example.test','authenticated','authenticated',now()),
    (chair_id,'waiver-chair@example.test','authenticated','authenticated',now()),
    (normal_id,'waiver-normal@example.test','authenticated','authenticated',now()),
    (other_id,'waiver-other@example.test','authenticated','authenticated',now());
  insert into public.staff_roles(user_id,role,is_super_admin) values (admin_id,'chair',true);
  assert not exists(select 1 from public.attendee_registrations where user_id=admin_id);
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  update public.conference_settings set registration_open=false where edition_year=2026;
  insert into app_private.committee_roster(edition_year,staff_role,full_name,invited_email,invited_by) values
    (2026,'program_member','테스트위원','waiver-member@example.test',admin_id),
    (2026,'secretariat','테스트사무','waiver-sec@example.test',admin_id);
  perform set_config('request.jwt.claim.sub','',true);
  insert into auth.users(id,email,aud,role,raw_user_meta_data)
    values (member_id,'waiver-member@example.test','authenticated','authenticated','{"full_name":"테스트위원"}');
  assert not exists(select 1 from public.attendee_registrations where user_id=member_id);
  update auth.users set email_confirmed_at=now() where id=member_id;
  select id,registration_serial into reg,saved from public.attendee_registrations
    where user_id=member_id and staff_registered and status='applied' and checked_in_at is null;
  assert reg is not null and saved=before_serial+1;
  assert exists(select 1 from public.registration_billing where registration_id=reg
    and amount=0 and status='waived' and updated_by is null);
  insert into auth.users(id,email,aud,role,email_confirmed_at)
    values (sec_id,'waiver-sec@example.test','authenticated','authenticated',now());
  assert exists(select 1 from public.attendee_registrations r left join public.registration_billing b on b.registration_id=r.id
    where r.user_id=sec_id and r.registration_serial=saved+1 and b.status is null);
  assert not exists(select 1 from app_private.review_email_outbox where recipient_id in (sec_id,member_id));
  raise notice 'PASS: verification, pre-verified signup, serial order, waiver and silent enrolment';

  perform set_config('request.jwt.claim.sub',sec_id::text,true);
  perform public.registration_desk_update(reg,'confirm');
  perform public.registration_desk_update(reg,'checkin');
  assert exists(select 1 from public.attendee_registrations where id=reg and checked_in_at is not null);
  assert (select count(*) from app_private.review_email_outbox where recipient_id=member_id
    and kind='registration_confirmed')=1;
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  perform public.registration_desk_update((select id from public.attendee_registrations where user_id=sec_id),'cancel');
  perform set_config('request.jwt.claim.sub','',true);
  update auth.users set email_confirmed_at=now() where id in (sec_id,member_id);
  assert exists(select 1 from public.attendee_registrations where id=reg and checked_in_at is not null and registration_serial=saved);
  assert exists(select 1 from public.attendee_registrations where user_id=sec_id and status='cancelled');
  raise notice 'PASS: secretariat check-in, owner cancellation, no duplicate or reactivation';

  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  insert into public.program_sessions(id,title,session_type,edition_year) values(session_key,'테스트','oral',2026);
  insert into public.session_chairs(session_id,user_id) values(session_key,chair_id);
  assert not exists(select 1 from public.attendee_registrations where user_id=chair_id);
  insert into public.attendee_registrations(user_id,edition_year,category,attendance_days)
    select id,2026,'faculty',array[date '2027-01-20'] from auth.users where id in (chair_id,normal_id,other_id);
  assert exists(select 1 from public.registration_billing b join public.attendee_registrations r on b.registration_id=r.id
    where r.user_id=chair_id and b.status='waived');
  insert into public.registration_billing(registration_id,amount,status,verified)
    select id,100000,'unpaid',true from public.attendee_registrations where user_id=normal_id;
  update public.session_chairs set user_id=normal_id where session_id=session_key;
  assert exists(select 1 from public.registration_billing b join public.attendee_registrations r on b.registration_id=r.id
    where r.user_id=normal_id and b.status='waived' and b.amount=0);
  insert into public.registration_billing(registration_id,amount,status,verified,payment_method,paid_at)
    select id,100000,'paid',true,'transfer',now() from public.attendee_registrations where user_id=other_id;
  perform public.chair_grant_staff(2026,'waiver-other@example.test','organizing_member');
  assert exists(select 1 from public.registration_billing b join public.attendee_registrations r on b.registration_id=r.id
    where r.user_id=other_id and not r.staff_registered and b.status='paid' and b.amount=100000);
  assert not has_function_privilege('authenticated','app_private.sync_staff_registration(uuid,integer,boolean)','execute');
  raise notice 'PASS: assignment in either order, unpaid waiver, paid preservation, private sync';
end $$;
rollback;
