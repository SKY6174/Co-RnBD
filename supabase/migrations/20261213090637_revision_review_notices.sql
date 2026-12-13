-- Allow only the nested, owner-scoped writes made by the resubmission trigger.
create function app_private.is_automatic_re_review(p_paper uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select pg_trigger_depth() > 1
    and coalesce(current_setting('co_rnbd.automatic_re_review', true) = p_paper::text, false);
$$;
revoke all on function app_private.is_automatic_re_review(uuid) from public, anon, authenticated;
grant execute on function app_private.is_automatic_re_review(uuid) to authenticated;

-- The source paper is still locked by the resubmission. Keep its earlier reviews intact.
create function app_private.assign_resubmitted_manuscript() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  previous_marker text := current_setting('co_rnbd.automatic_re_review', true);
  candidate uuid;
  assigned integer := 0;
begin
  if auth.uid() is distinct from new.owner_id
    or new.edition_year is distinct from app_private.current_edition_year() then
    return new;
  end if;

  perform set_config('co_rnbd.automatic_re_review', new.id::text, true);
  for candidate in
    select r.reviewer_id
    from public.reviews r
    join auth.users u on u.id = r.reviewer_id and u.email_confirmed_at is not null
    left join public.profiles profile on profile.user_id = r.reviewer_id
    join public.review_committee c on c.email = lower(u.email)
      and c.edition_year = new.edition_year and c.track = new.track
      and c.committee_role = 'reviewer' and c.active
    where r.paper_id = new.id and r.manuscript_submitted_at = old.submitted_at
      and r.revoked_at is null and r.review_state <> 'declined'
      and not app_private.paper_review_conflict(new, r.reviewer_id)
      and not coalesce(lower(btrim(profile.email)) = nullif(lower(btrim(new.contact_email)), ''), false)
      and not exists (
        select 1 from public.paper_authors a where a.paper_id = new.id
          and lower(btrim(a.email)) = lower(btrim(profile.email))
      )
    order by r.reviewer_id
    limit 2
    for no key update of c for share of u
  loop
    insert into public.reviews(paper_id, reviewer_id) values (new.id, candidate);
    assigned := assigned + 1;
  end loop;
  if assigned > 0 then
    update public.papers set status = 'under_review' where id = new.id;
  end if;
  perform set_config('co_rnbd.automatic_re_review', coalesce(previous_marker, ''), true);
  return new;
end;
$$;
revoke all on function app_private.assign_resubmitted_manuscript() from public, anon, authenticated;

-- The existing paper_events_papers trigger records the resubmission first.
create trigger reassign_resubmitted_manuscript after update of status on public.papers
  for each row when (
    old.status = 'revision' and new.status = 'submitted'
    and new.submitted_at is distinct from old.submitted_at
  )
  execute function app_private.assign_resubmitted_manuscript();

create function app_private.label_automatic_re_review_events() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.actor_id := null;
  new.actor_label := '시스템 자동 재심 배정';
  return new;
end;
$$;
revoke all on function app_private.label_automatic_re_review_events() from public, anon, authenticated;

create trigger label_automatic_re_review_events before insert on public.paper_events
  for each row when (
    new.action in ('review_assigned', 'paper_status_changed')
    and app_private.is_automatic_re_review(new.paper_id)
  )
  execute function app_private.label_automatic_re_review_events();

-- CC belongs to the paper's edition. Use the account's current verified email.
create function app_private.re_review_cc(p_paper uuid, p_recipient text) returns setof text
language sql stable security definer set search_path = '' as $$
  select distinct lower(u.email)
  from public.papers p
  join app_private.conference_staff s on s.edition_year = p.edition_year
  join auth.users u on u.id = s.user_id
  where p.id = p_paper and p.edition_year = app_private.current_edition_year()
    and s.staff_role in ('co_chair', 'program_chair') and s.revoked_at is null and s.expires_at > now()
    and u.email_confirmed_at is not null and lower(u.email) <> p_recipient
    and char_length(u.email) <= 254 and u.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and not app_private.paper_review_conflict(p, u.id)
    and not exists (select 1 from app_private.email_suppressions blocked where blocked.email = lower(u.email))
  order by 1
  limit 49;
$$;
revoke all on function app_private.re_review_cc(uuid, text) from public, anon, authenticated;

-- New assignments of revised manuscripts use the re-review template, including manual replacements.
create function app_private.stamp_re_review_mail() returns trigger
language plpgsql security definer set search_path = '' as $$
declare copies jsonb;
begin
  if not app_private.is_revised_submission(new.paper_id, (new.payload->>'manuscriptAt')::timestamptz) then
    return new;
  end if;
  select coalesce(jsonb_agg(email order by email), '[]'::jsonb) into copies
    from app_private.re_review_cc(new.paper_id, new.recipient_email) as copy(email);
  new.payload := new.payload || jsonb_build_object('version', 9, 'cc', copies);
  return new;
end;
$$;
revoke all on function app_private.stamp_re_review_mail() from public, anon, authenticated;

create trigger stamp_re_review_mail before insert on app_private.review_email_outbox
  for each row when (new.kind = 'reviewer_assignment' and new.payload->>'version' = '1')
  execute function app_private.stamp_re_review_mail();

-- Preserve the existing manual permissions and reviewer checks.
create or replace function app_private.guard_review_assignment() returns trigger
language plpgsql set search_path='' as $$
declare p public.papers; active_count integer;
begin
  select * into p from public.papers where id=new.paper_id for no key update;
  if not (app_private.can_manage_paper_reviews(new.paper_id)
    or (app_private.is_automatic_re_review(p.id) and auth.uid() = p.owner_id)) or p.id is null or p.edition_year<>app_private.current_edition_year()
    or p.status not in ('submitted','under_review') or p.submitted_at is null then raise exception 'Only chairs can assign submitted current papers'; end if;
  if new.revoked_at is not null or new.revoked_by is not null or new.revocation_reason<>'' then raise exception 'New assignments cannot be revoked'; end if;
  new.manuscript_submitted_at:=p.submitted_at;
  select count(*) into active_count from public.reviews where paper_id=p.id and manuscript_submitted_at=p.submitted_at and revoked_at is null and review_state<>'declined';
  if active_count>=2 then raise exception 'At most two active reviewers may be assigned'; end if;
  return new;
end; $$;

create or replace function app_private.guard_paper_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'submitted' and new.status = 'under_review'
    and (app_private.can_manage_paper_reviews(old.id)
      or (app_private.is_automatic_re_review(old.id) and auth.uid() = old.owner_id))
    and (to_jsonb(new) - 'status') is not distinct from (to_jsonb(old) - 'status')
  then
    new.updated_at := now();
    return new;
  end if;
  -- Author withdrawal (only through public.withdraw_paper): status and withdrawal fields only.
  if new.status = 'withdrawn' and old.status <> 'withdrawn' then
    if not app_private.is_chair() then
      if auth.uid() is distinct from old.owner_id or old.status not in ('submitted','under_review','revision','accepted') then
        raise exception 'Only the author can withdraw a submitted paper';
      end if;
      if (to_jsonb(new) - array['status','withdrawn_at','withdrawal_reason','updated_at'])
         is distinct from (to_jsonb(old) - array['status','withdrawn_at','withdrawal_reason','updated_at']) then
        raise exception 'Withdrawal cannot change other paper fields';
      end if;
    end if;
    new.withdrawn_at := now(); new.withdrawal_reason := btrim(coalesce(new.withdrawal_reason, ''));
    new.updated_at := now();
    return new;
  end if;
  if old.status = 'withdrawn' and not app_private.is_chair() then
    raise exception 'A withdrawn paper can only be changed by the chair';
  end if;
  if not app_private.is_chair() and app_private.is_paper_editor(old.id) then
    if new.status not in ('revision','accepted','rejected') or
      (to_jsonb(new)-array['status','decision_note','final_presentation','assigned_session','decided_by','decided_at','decision_published_at','decision_exception_reason','updated_at'])
      is distinct from
      (to_jsonb(old)-array['status','decision_note','final_presentation','assigned_session','decided_by','decided_at','decision_published_at','decision_exception_reason','updated_at']) then
      raise exception 'Editors may change decision fields only';
    end if;
    new.updated_at:=now(); return new;
  end if;
  if not app_private.is_chair() then
    if new.id <> old.id
      or new.created_at is distinct from old.created_at
      or new.owner_id <> old.owner_id
      or new.edition_year <> old.edition_year
      or new.decision_note <> old.decision_note
      or new.final_presentation is distinct from old.final_presentation
      or new.assigned_session is distinct from old.assigned_session
      or new.decided_at is distinct from old.decided_at
      or (new.status <> 'submitted' and new.submitted_at is distinct from old.submitted_at)
    then
      raise exception 'Only chairs may change identity or decision fields';
    end if;
    if old.status not in ('draft', 'revision')
      or (new.status not in ('draft', 'submitted') and not (old.status = 'revision' and new.status = 'revision'))
    then
      raise exception 'Paper is not editable';
    end if;
  end if;
  if new.status = 'submitted' and old.status <> 'submitted' then
    if not app_private.is_chair() and old.status <> 'revision' and not exists (
      select 1 from public.conference_settings s
      where s.edition_year = new.edition_year
        and s.submissions_open
        and (s.submission_deadline is null or now() <= s.submission_deadline)
    ) then
      raise exception 'Submissions are not open';
    end if;
    if not exists (select 1 from public.paper_authors where paper_id = new.id)
    then
      raise exception 'At least one author is required';
    end if;
    if not exists (select 1 from public.paper_files where paper_id = new.id and file_stage = 'submission')
    then
      raise exception 'A submission PDF is required';
    end if;
    new.submitted_at := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- Revalidate copies at dispatch without mutating a provider retry.
create or replace function app_private.process_review_email_queue() returns void
language plpgsql security definer set search_path='' as $$
declare q record; cfg app_private.review_email_config; token text; provider text; expired boolean; active_cc jsonb;
begin
  -- Never wait on another scheduler or an enqueue transaction.
  if not pg_try_advisory_xact_lock(6182741301) then return; end if;
  select * into cfg from app_private.review_email_config where id;
  -- Always collect acknowledgments, including while delivery is disabled.
  for q in select o.*,r.id as response_id,r.status_code,r.content,r.timed_out
    from app_private.review_email_outbox o left join net._http_response r on r.id=o.request_id
    where o.status='sending' and (r.id is not null or o.attempted_at<now()-interval '2 minutes')
    order by o.created_at limit 50 for update of o skip locked
  loop
    provider:=null;
    if q.status_code between 200 and 299 and not coalesce(q.timed_out,false) then
      begin provider:=q.content::jsonb->>'id'; exception when others then provider:=null; end;
    end if;
    if provider ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      update app_private.review_email_outbox set status='sent',provider_id=provider,sent_at=now(),last_error='' where id=q.id;
    elsif q.status_code between 400 and 499 and q.status_code not in (408,429) then
      update app_private.review_email_outbox set status='failed',last_error='http_'||q.status_code where id=q.id;
    else
      expired:=q.first_attempt_at<now()-interval '23 hours';
      update app_private.review_email_outbox set
        status=case when expired then 'uncertain' when q.attempts>=8 then 'failed' else 'retry' end,
        last_error=case when expired then 'idempotency_window' when q.response_id is null or coalesce(q.timed_out,false) then 'response_timeout'
          else 'http_'||coalesce(q.status_code::text,'unknown') end,
        next_attempt_at=now()+make_interval(secs=>least(3600,60*power(2,least(q.attempts,6))::integer))
      where id=q.id;
    end if;
  end loop;
  if not coalesce(cfg.enabled,false) then return; end if;
  select decrypted_secret into token from vault.decrypted_secrets where name='review_email_webhook_token' limit 1;
  if token is null or length(token)<32 then
    update app_private.review_email_config set last_error='hook_not_configured' where id; return;
  end if;
  update app_private.review_email_config set last_error='' where id and last_error<>'';
  for q in select * from app_private.review_email_outbox
    where status in ('queued','retry') and next_attempt_at<=now()
      and (kind<>'review_submitted' or cfg.review_submitted_enabled)
      and (kind not in ('paper_submitted','paper_resubmitted') or cfg.paper_submitted_enabled)
      and (kind not in ('author_submission_receipt','author_resubmission_receipt') or cfg.author_receipt_enabled)
      and (kind not in ('registration_received','registration_confirmed','registration_cancelled') or cfg.registration_enabled) order by created_at,id limit 2 for update skip locked
  loop
    if q.first_attempt_at is not null and q.first_attempt_at<now()-interval '23 hours' then
      update app_private.review_email_outbox set status='uncertain',last_error='idempotency_window' where id=q.id; continue;
    end if;
    if q.attempts>=8 then
      update app_private.review_email_outbox set status='failed',last_error='attempt_limit' where id=q.id; continue;
    end if;
    if not exists(select 1 from auth.users u where u.id=q.recipient_id and u.email_confirmed_at is not null and lower(u.email)=q.recipient_email) then
      update app_private.review_email_outbox set status='cancelled',last_error='recipient_changed' where id=q.id; continue;
    end if;
    if not q.is_test then
      if q.kind in ('registration_received','registration_confirmed','registration_cancelled') then
        -- Send only while the registration is still in the state the mail describes.
        if not exists(select 1 from public.attendee_registrations r
          where r.id=q.registration_id and r.user_id=q.recipient_id and r.status=q.payload->>'registrationStatus'
            and r.edition_year=app_private.current_edition_year()) then
          update app_private.review_email_outbox set status='cancelled',last_error='registration_obsolete' where id=q.id; continue;
        end if;
      end if;
      if q.kind in ('author_submission_receipt','author_resubmission_receipt') then
        -- A receipt confirms a committed historical submission, not the current editorial state.
        if not exists(select 1 from public.papers p join public.paper_events e on e.paper_id=p.id
          where p.id=q.paper_id and p.owner_id=q.recipient_id
            and e.id=(q.payload->>'submissionEventId')::uuid and e.action='paper_submitted'
            and e.after_data->>'status'='submitted'
            and (e.after_data->>'submitted_at')::timestamptz=(q.payload->>'manuscriptAt')::timestamptz
            and e.before_data->>'status'=case when q.kind='author_submission_receipt' then 'draft' else 'revision' end) then
          update app_private.review_email_outbox set status='cancelled',last_error='receipt_unavailable' where id=q.id; continue;
        end if;
      end if;
      if q.kind in ('paper_submitted','paper_resubmitted') then
        if not exists(select 1 from public.papers p where p.id=q.paper_id and p.status<>'draft'
          and p.edition_year=app_private.current_edition_year()
          and p.submitted_at=(q.payload->>'manuscriptAt')::timestamptz) then
          update app_private.review_email_outbox set status='cancelled',last_error='submission_obsolete' where id=q.id; continue;
        end if;
        if not exists(select 1 from app_private.review_submission_recipients(q.paper_id) t
          where t.user_id=q.recipient_id and t.email=q.recipient_email) then
          update app_private.review_email_outbox set status='cancelled',last_error='recipient_role_changed' where id=q.id; continue;
        end if;
      end if;
      if q.kind='review_submitted' then
        if not exists(select 1 from public.reviews r join public.papers p on p.id=r.paper_id
          where r.id=q.review_id and r.paper_id=q.paper_id and r.revoked_at is null and r.review_state='submitted'
            and r.manuscript_submitted_at=p.submitted_at and p.status<>'draft'
            and p.edition_year=app_private.current_edition_year()
            and md5(jsonb_build_array(r.recommendation,r.comments)::text)=q.payload->>'reviewFingerprint') then
          update app_private.review_email_outbox set status='cancelled',last_error='review_obsolete' where id=q.id; continue;
        end if;
        if not exists(select 1 from app_private.review_submission_recipients(q.paper_id) t
          where t.user_id=q.recipient_id and t.email=q.recipient_email) then
          update app_private.review_email_outbox set status='cancelled',last_error='recipient_role_changed' where id=q.id; continue;
        end if;
      end if;
      if q.kind='reviewer_assignment' and not exists(
        select 1 from public.reviews r join public.papers p on p.id=r.paper_id
        where r.id=q.review_id and r.revoked_at is null and r.review_state<>'declined'
          and r.manuscript_submitted_at=p.submitted_at and p.status in ('submitted','under_review')) then
        update app_private.review_email_outbox set status='cancelled',last_error='assignment_obsolete' where id=q.id; continue;
      end if;
      if q.kind='decision' and not exists(
        select 1 from public.papers p where p.id=q.paper_id and p.status=q.payload->>'decision'
          and p.decision_published_at=(q.payload->>'publishedAt')::timestamptz
          and p.submitted_at=(q.payload->>'manuscriptAt')::timestamptz) then
        update app_private.review_email_outbox set status='cancelled',last_error='decision_obsolete' where id=q.id; continue;
      end if;
    end if;
    if q.kind = 'reviewer_assignment' and q.payload->>'version' = '9' then
      select coalesce(jsonb_agg(address order by address), '[]'::jsonb) into active_cc
        from jsonb_array_elements_text(q.payload->'cc') as copy(address)
        where copy.address in (select app_private.re_review_cc(q.paper_id, q.recipient_email));
      if active_cc is distinct from q.payload->'cc' then
        if q.first_attempt_at is not null then
          -- Keep the provider payload immutable after the first dispatch attempt.
          update app_private.review_email_outbox set status='cancelled', last_error='cc_recipient_role_changed'
            where id=q.id;
          continue;
        end if;
        q.payload := jsonb_set(q.payload, '{cc}', active_cc);
        update app_private.review_email_outbox set payload=q.payload where id=q.id;
      end if;
    end if;
    begin
      update app_private.review_email_outbox set status='sending',attempts=attempts+1,
        first_attempt_at=coalesce(first_attempt_at,now()),attempted_at=now(),last_error='',
        request_id=net.http_post(url:=cfg.endpoint,headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||token),
          body:=q.payload||jsonb_build_object('eventId',q.id,'test',q.is_test),timeout_milliseconds:=12000)
      where id=q.id;
    exception when others then
      -- A transient network extension/config issue must not roll back a paper decision.
      update app_private.review_email_outbox set status='retry',last_error='dispatch_unavailable',
        attempts=attempts+1,first_attempt_at=coalesce(first_attempt_at,now()),next_attempt_at=now()+interval '5 minutes' where id=q.id;
    end;
  end loop;
end; $$;
