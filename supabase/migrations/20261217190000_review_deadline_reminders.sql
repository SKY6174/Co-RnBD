-- First-round and revised assignments use the same deadlines as review_window_open.
-- Keep the existing v1/v9 delivery and CC fields. New requests include the review ID
-- so that links resolve only within the signed-in reviewer's current assignments.
create or replace function app_private.stamp_re_review_mail() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  revised boolean := app_private.is_revised_submission(new.paper_id, (new.payload->>'manuscriptAt')::timestamptz);
  deadline timestamptz;
  copies jsonb;
begin
  select coalesce(case when revised then s.re_review_deadline end, s.review_deadline)
    into deadline from public.conference_settings s
    join public.papers p on p.edition_year = s.edition_year where p.id = new.paper_id;
  if new.review_id is not null then
    new.payload := new.payload || jsonb_build_object('reviewId', new.review_id, 'reviewDeadline', deadline);
  end if;
  if revised then
    select coalesce(jsonb_agg(email order by email), '[]'::jsonb) into copies
      from app_private.re_review_cc(new.paper_id, new.recipient_email) as copy(email);
    new.payload := new.payload || jsonb_build_object('version', 9, 'cc', copies);
  end if;
  return new;
end; $$;

alter table app_private.review_email_outbox drop constraint review_email_outbox_kind_check;
alter table app_private.review_email_outbox add constraint review_email_outbox_kind_check check (kind in (
  'reviewer_assignment', 'review_reminder', 'decision', 'review_submitted', 'paper_submitted',
  'paper_resubmitted', 'author_submission_receipt', 'author_resubmission_receipt',
  'registration_received', 'registration_confirmed', 'registration_cancelled', 'announcement', 'consent_notice'
));

create or replace function app_private.set_review_email_reply_to() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.payload := new.payload || jsonb_build_object('replyTo',
    case when new.kind in ('reviewer_assignment','review_reminder','decision','review_submitted')
      then 'chair@co-rnbd.org' else 'office@co-rnbd.org' end);
  return new;
end; $$;

-- Use the same eligibility check at enqueue and immediately before each dispatch.
-- The minute worker can catch up later the same KST day. A late assignment gets
-- its assignment email, never a catch-up reminder for a slot it missed.
create view app_private.due_review_reminders with (security_invoker = true) as
  select r.id as review_id, p.id as paper_id, r.reviewer_id, lower(u.email) as email,
    coalesce(nullif(btrim(pr.full_name), ''), '회원') as recipient_name,
    p.edition_year, e.title as conference_title, p.title, p.track, p.submitted_at,
    phase.revised, due.deadline, slot.days,
    'review-reminder:' || r.id || ':' || extract(epoch from due.deadline) || ':' || slot.days as event_key
  from public.conference_editions e
  join public.conference_settings s on s.edition_year = e.year and s.reviews_open
  join public.papers p on p.edition_year = e.year and p.status = 'under_review'
  join public.reviews r on r.paper_id = p.id and r.manuscript_submitted_at = p.submitted_at
  join auth.users u on u.id = r.reviewer_id
  left join public.profiles pr on pr.user_id = r.reviewer_id
  cross join lateral (select app_private.is_revised_submission(p.id, p.submitted_at) as revised) phase
  cross join lateral (select coalesce(case when phase.revised then s.re_review_deadline end, s.review_deadline) as deadline) due
  cross join (values (3), (1)) slot(days)
  where e.status = 'current' and r.revoked_at is null and r.declined_at is null
    and r.review_state in ('assigned','draft') and r.submitted_at is null
    and u.email_confirmed_at is not null and u.deleted_at is null and not u.is_anonymous
    and (u.banned_until is null or u.banned_until <= now())
    and length(u.email) <= 254 and u.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and not exists (select 1 from app_private.email_suppressions b where b.email = lower(u.email))
    and (due.deadline at time zone 'Asia/Seoul')::date - (now() at time zone 'Asia/Seoul')::date = slot.days
    and due.deadline - slot.days * interval '24 hours' between r.assigned_at and now();
revoke all on app_private.due_review_reminders from public, anon, authenticated, service_role;

create function app_private.enqueue_review_reminders() returns void
language sql security invoker set search_path = '' as $$
  insert into app_private.review_email_outbox(event_key, paper_id, review_id, recipient_id,
    recipient_email, kind, payload)
  select d.event_key, d.paper_id, d.review_id, d.reviewer_id, d.email, 'review_reminder',
    jsonb_build_object('kind','review_reminder', 'version',10, 'reviewId',d.review_id,
      'reviewDeadline',d.deadline, 'reminderDays',d.days, 'reReview',d.revised,
      'recipient',d.email, 'recipientName',d.recipient_name, 'paperId',d.paper_id,
      'conferenceTitle',d.conference_title, 'editionYear',d.edition_year, 'track',d.track,
      'paperTitle',d.title, 'manuscriptAt',d.submitted_at, 'note','')
  from app_private.due_review_reminders d
  where not exists (select 1 from app_private.review_email_outbox o where o.event_key = d.event_key)
  on conflict (event_key) do nothing;
$$;
revoke all on function app_private.enqueue_review_reminders() from public, anon, authenticated, service_role;

-- Reuse the single locked minute worker, provider idempotency and delivery feedback.
-- Change only the scheduler and the pre-dispatch guard, preserving other mail kinds.
do $patch$
declare
  worker text := pg_get_functiondef('app_private.process_review_email_queue()'::regprocedure);
  history text := pg_get_functiondef('app_private.review_email_status(uuid)'::regprocedure);
  queue_anchor constant text := 'for q in select * from app_private.review_email_outbox';
  check_anchor constant text := 'if not q.is_test then';
  history_anchor constant text := 'can_read_all or q.kind=''reviewer_assignment''';
begin
  if strpos(worker, queue_anchor) = 0 or strpos(worker, check_anchor) = 0 or strpos(history, history_anchor) = 0
    then raise exception 'Unexpected review mail worker or history definition'; end if;
  worker := replace(worker, queue_anchor, $body$
  begin
    perform app_private.enqueue_review_reminders();
  exception when others then
    -- A reminder failure must not roll back a review or interrupt unrelated mail.
    raise warning 'Review reminder scheduling failed (%)', sqlstate;
  end;
  $body$ || queue_anchor);
  worker := replace(worker, check_anchor, check_anchor || $body$
      if q.kind = 'review_reminder' and not exists (
        select 1 from app_private.due_review_reminders d
        where d.review_id = q.review_id and d.paper_id = q.paper_id and d.reviewer_id = q.recipient_id
          and d.email = q.recipient_email and d.event_key = q.event_key
      ) then
        update app_private.review_email_outbox set status='cancelled',last_error='reminder_obsolete' where id=q.id;
        continue;
      end if;
  $body$);
  execute worker;
  execute replace(history, history_anchor, 'can_read_all or q.kind in (''reviewer_assignment'', ''review_reminder'')');
end; $patch$;
