-- No direct deletion interface for a browser role. Keep an audit row after
-- deletion, independent of the lifetime of the paper and of both sessions.
set local lock_timeout = '2s';
revoke delete, truncate on public.papers from public, anon, authenticated;

create table app_private.paper_deletions (
  id uuid primary key default gen_random_uuid(),
  actor uuid not null,
  paper_id uuid not null,
  edition_year integer not null,
  requested_at timestamptz not null default clock_timestamp(),
  source_session uuid,
  version text,
  deleted_at timestamptz,
  password_session uuid unique,
  file_ids uuid[] not null default '{}'
);
create unique index paper_deletions_pending_actor on app_private.paper_deletions(actor)
  where deleted_at is null;
alter table app_private.paper_deletions enable row level security;
revoke all on app_private.paper_deletions from public, anon, authenticated, service_role;
create policy deny_direct_access on app_private.paper_deletions as restrictive
  for all to public using (false) with check (false);

-- This helper is internal to the privileged functions, never callable by clients.
create function app_private.require_paper_super_admin() returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := auth.uid();
begin
  perform 1 from public.staff_roles s
    where s.user_id = actor_id and s.role = 'chair' and s.is_super_admin for share;
  if not found then
    raise exception 'Super admin required' using errcode = '42501';
  end if;
  return actor_id;
end $$;
revoke all on function app_private.require_paper_super_admin() from public, anon, authenticated, service_role;

-- A snapshot fingerprint for optimistic concurrency, never an authorization token.
create function app_private.paper_deletion_version(target public.papers) returns text
language sql stable set search_path = '' as $$
  select md5(jsonb_build_array(
    to_jsonb(target),
    (select jsonb_agg(to_jsonb(r) order by r.id) from public.reviews r where r.paper_id = target.id),
    (select jsonb_agg(f.id order by f.id) from public.paper_files f where f.paper_id = target.id),
    (select jsonb_agg(to_jsonb(a) order by a.sort_order) from public.paper_authors a where a.paper_id = target.id)
  )::text)
$$;
revoke all on function app_private.paper_deletion_version(public.papers) from public, anon, authenticated, service_role;

create function app_private.begin_paper_deletion(
  p_id uuid, p_updated_at timestamptz, p_reviews integer, p_files integer
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := app_private.require_paper_super_admin();
  original uuid := (auth.jwt()->>'session_id')::uuid;
  target public.papers;
  request_id uuid;
begin
  if not exists (select 1 from auth.sessions s where s.id=original and s.user_id=actor_id
      and (s.not_after is null or s.not_after > now())) then
    raise exception 'Session expired' using errcode='42501';
  end if;
  select p.* into target from public.papers p
    where p.id=p_id and p.edition_year=app_private.current_edition_year()
      and p.submitted_at is not null and p.status <> 'draft' and p.updated_at=p_updated_at;
  if not found or p_reviews is distinct from (select count(*) from public.reviews where paper_id=p_id)
      or p_files is distinct from (select count(*) from public.paper_files where paper_id=p_id) then
    raise exception 'Paper selection changed';
  end if;
  if exists(select 1 from public.session_presentations where paper_id=p_id) then
    raise exception 'Remove the paper from its session';
  end if;
  -- Replacing a pending request invalidates all older attempts by the same actor.
  insert into app_private.paper_deletions(actor,paper_id,edition_year,source_session,version)
    values (actor_id,p_id,target.edition_year,original,app_private.paper_deletion_version(target))
    on conflict (actor) where deleted_at is null do update
      set id=excluded.id, paper_id=excluded.paper_id, edition_year=excluded.edition_year,
          source_session=excluded.source_session, requested_at=clock_timestamp(), version=excluded.version
    returning id into request_id;
  return request_id;
end $$;

create function app_private.delete_paper(p_request uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := app_private.require_paper_super_admin();
  fresh uuid := (auth.jwt()->>'session_id')::uuid;
  req app_private.paper_deletions;
  target public.papers;
  prefix text;
begin
  select * into req from app_private.paper_deletions
    where id=p_request and actor=actor_id and deleted_at is null for update;
  if not found or req.requested_at < clock_timestamp() - interval '5 minutes'
    or not exists (
      select 1 from auth.sessions s
      join auth.mfa_amr_claims a on a.session_id=s.id and a.authentication_method='password'
      join auth.sessions orig on orig.id=req.source_session and orig.user_id=s.user_id
      where s.id=fresh and s.id<>orig.id and s.user_id=actor_id and s.created_at>req.requested_at
        and (s.not_after is null or s.not_after > now())
        and (orig.not_after is null or orig.not_after > now())
    ) then
    raise exception 'Fresh password required' using errcode='42501';
  end if;

  select p.* into target from public.papers p join public.conference_editions e on e.year=p.edition_year
    where p.id=req.paper_id and e.status='current' and e.year=req.edition_year
      and p.submitted_at is not null and p.status <> 'draft' for update of p for share of e;
  if not found then raise exception 'Paper selection changed'; end if;
  perform 1 from public.reviews where paper_id=target.id for update;
  if req.version is distinct from app_private.paper_deletion_version(target) then
    raise exception 'Paper selection changed';
  end if;
  if exists(select 1 from public.session_presentations where paper_id=target.id) then
    raise exception 'Remove the paper from its session';
  end if;

  -- Keep delivery/suppression records. Never dispatch another notice for this paper.
  perform 1 from app_private.review_email_outbox where paper_id=target.id for update;
  if exists(select 1 from app_private.review_email_outbox where paper_id=target.id and status='sending') then
    raise exception 'Paper email in progress';
  end if;
  update app_private.review_email_outbox set status='cancelled',last_error='paper_deleted'
    where paper_id=target.id and status in ('queued','retry');

  prefix := target.owner_id::text || '/' || target.id::text || '/';
  if exists (select 1 from public.paper_files where paper_id=target.id
             and not starts_with(storage_path, prefix)) then
    raise exception 'Paper file path mismatch';
  end if;
  update app_private.paper_deletions set deleted_at=clock_timestamp(), password_session=fresh,
    source_session=null, version=null,
    file_ids=array(select o.id from storage.objects o where o.bucket_id='paper-pdfs'
      and starts_with(o.name,prefix))
    where id=req.id;

  -- Child guards need the current paper to exist while each row is removed.
  delete from public.paper_publication_consents where paper_id=target.id;
  delete from public.paper_final_checks where paper_id=target.id;
  delete from public.reviews where paper_id=target.id;
  delete from public.paper_files where paper_id=target.id;
  delete from public.paper_authors where paper_id=target.id;
  delete from public.papers where id=target.id;
  if not found then raise exception 'Paper selection changed'; end if;
end $$;

-- The Storage API requires SELECT and DELETE. Only exact object IDs captured by
-- a completed deletion qualify. A replacement at the same path is out of scope.
create function app_private.deleted_paper_objects(p_request uuid)
returns setof uuid language sql stable security definer set search_path = '' as $$
  select o.id from app_private.paper_deletions d
  cross join lateral unnest(d.file_ids) item(id)
  join storage.objects o on o.id=item.id and o.bucket_id='paper-pdfs'
  where d.deleted_at is not null and (p_request is null or d.id=p_request)
    and exists (select 1 from public.staff_roles s where s.user_id=auth.uid()
                and s.role='chair' and s.is_super_admin)
    and not exists(select 1 from public.paper_files f where f.storage_path=o.name)
$$;

alter policy paper_storage_read on storage.objects using (
  bucket_id='paper-pdfs' and (
    exists (select 1 from public.paper_files f join public.papers p on p.id=f.paper_id
      where f.storage_path=objects.name and
        (f.file_stage='submission' or p.owner_id=(select auth.uid()) or (select app_private.is_chair())))
    or id in (select app_private.deleted_paper_objects(null))
  )
);
alter policy paper_storage_cleanup on storage.objects using (
  bucket_id='paper-pdfs' and (
    ((storage.foldername(name))[1]=(select auth.uid())::text
      and not exists (select 1 from public.paper_files f where f.storage_path=objects.name))
    or id in (select app_private.deleted_paper_objects(null))
  )
);

create function public.begin_paper_deletion(
  p_id uuid, p_updated_at timestamptz, p_reviews integer, p_files integer
) returns uuid language sql security invoker set search_path = ''
begin atomic
  select app_private.begin_paper_deletion(p_id,p_updated_at,p_reviews,p_files);
end;
create function public.delete_paper(p_request uuid) returns void
language sql security invoker set search_path = ''
begin atomic
  select app_private.delete_paper(p_request);
end;
create function public.pending_paper_files(p_request uuid default null) returns text[]
language sql stable security invoker set search_path = ''
begin atomic
  select array(select o.name from storage.objects o where o.bucket_id='paper-pdfs'
    and o.id in (select app_private.deleted_paper_objects(p_request)) order by o.name);
end;

revoke all on function app_private.begin_paper_deletion(uuid,timestamptz,integer,integer),
  app_private.delete_paper(uuid), app_private.deleted_paper_objects(uuid),
  public.begin_paper_deletion(uuid,timestamptz,integer,integer),
  public.delete_paper(uuid), public.pending_paper_files(uuid)
  from public, anon, service_role;
grant execute on function app_private.begin_paper_deletion(uuid,timestamptz,integer,integer),
  app_private.delete_paper(uuid), app_private.deleted_paper_objects(uuid),
  public.begin_paper_deletion(uuid,timestamptz,integer,integer),
  public.delete_paper(uuid), public.pending_paper_files(uuid) to authenticated;
notify pgrst, 'reload schema';
