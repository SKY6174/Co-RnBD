-- A revision reuses the paper ID, but needs a newly uploaded manuscript.
-- Storage records the object's creation time independently of the paper_files insert.
create function app_private.require_revision_manuscript() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() = old.owner_id and not exists (
    select 1
    from public.paper_files f
    join storage.objects o on o.bucket_id = 'paper-pdfs' and o.name = f.storage_path
    where f.paper_id = old.id and f.file_stage = 'submission' and f.uploaded_by = old.owner_id
      and o.created_at > greatest(old.submitted_at, old.decision_published_at, old.created_at)
  ) then
    raise exception 'A new revision manuscript is required' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function app_private.require_revision_manuscript() from public, anon, authenticated;

create trigger guard_revision_manuscript before update of status on public.papers
  for each row when (old.status = 'revision' and new.status = 'submitted')
  execute function app_private.require_revision_manuscript();

-- Stamp new decision notifications only. A provider retry must keep the queued event's renderer.
create function app_private.stamp_author_decision_mail_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.payload := jsonb_set(new.payload, '{version}', '8'::jsonb);
  return new;
end;
$$;
revoke all on function app_private.stamp_author_decision_mail_version() from public, anon, authenticated;

create trigger author_decision_mail_version before insert on app_private.review_email_outbox
  for each row when (new.kind = 'decision' and new.payload->>'version' = '1')
  execute function app_private.stamp_author_decision_mail_version();
