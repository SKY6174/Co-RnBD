-- Reuse the verified, expiring current-edition committee appointments.
create function app_private.review_desk_role() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when auth.uid() is null then null
    when app_private.is_chair() then 'chair'
    when staff.role in ('co_chair', 'program_chair') then staff.role
    when exists (
      select 1 from public.review_committee c
      where c.edition_year = app_private.current_edition_year()
        and c.active and c.committee_role = 'associate_editor'
        and app_private.is_associate_editor(c.edition_year, c.track)
    ) then 'associate_editor'
  end
  from (select app_private.committee_access_role(app_private.current_edition_year()) as role) staff;
$$;
revoke all on function app_private.review_desk_role() from public, anon, authenticated;
grant execute on function app_private.review_desk_role() to authenticated;

create function public.review_desk_role() returns text
language sql stable security invoker set search_path = '' as $$
  select app_private.review_desk_role();
$$;
revoke all on function public.review_desk_role() from public, anon, authenticated;
grant execute on function public.review_desk_role() to authenticated;

create function app_private.paper_review_conflict(p public.papers, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p.owner_id = p_user
    or exists (
      select 1 from auth.users u
      where u.id = p_user and (
        nullif(lower(btrim(p.contact_email)), '') = lower(u.email)
        or exists (select 1 from public.paper_authors a
          where a.paper_id = p.id and lower(btrim(a.email)) = lower(u.email))
      )
    )
    or exists (select 1 from public.reviews r
      where r.paper_id = p.id and r.reviewer_id = p_user and r.review_state = 'declined');
$$;
revoke all on function app_private.paper_review_conflict(public.papers, uuid) from public, anon, authenticated;

create function app_private.can_manage_paper_reviews(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.papers p
    where p.id = p_id and p.edition_year = app_private.current_edition_year()
      and p.status <> 'draft' and p.submitted_at is not null
      and case app_private.review_desk_role()
        when 'chair' then true
        when 'co_chair' then not app_private.paper_review_conflict(p, auth.uid())
        when 'program_chair' then not app_private.paper_review_conflict(p, auth.uid())
        else false
      end
  );
$$;
revoke all on function app_private.can_manage_paper_reviews(uuid) from public, anon, authenticated;
grant execute on function app_private.can_manage_paper_reviews(uuid) to authenticated;

create or replace function app_private.is_paper_editor(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.papers p
    where p.id = p_id and p.edition_year = app_private.current_edition_year()
      and p.status <> 'draft' and p.submitted_at is not null
      and (app_private.review_desk_role() = 'program_chair'
        or app_private.is_associate_editor(p.edition_year, p.track))
      and not app_private.paper_review_conflict(p, auth.uid())
  );
$$;

create policy papers_review_managers_read on public.papers for select to authenticated
  using (app_private.can_manage_paper_reviews(id));
create policy reviews_review_managers_read on public.reviews for select to authenticated
  using (app_private.can_manage_paper_reviews(paper_id));

-- Both committee leads manage reviewer entries. Field decision grants keep the existing chair policy.
alter policy committee_read on public.review_committee using (
  (select app_private.is_chair()) or user_id = (select auth.uid())
  or app_private.is_associate_editor(edition_year, track)
  or (edition_year = (select app_private.current_edition_year())
    and (select app_private.review_desk_role()) in ('co_chair', 'program_chair'))
);

create function app_private.can_edit_review_roster(p_year integer, p_role text) returns boolean
language sql stable security invoker set search_path = '' as $$
  select app_private.is_chair()
    or (p_year = app_private.current_edition_year() and p_role = 'reviewer'
      and app_private.review_desk_role() in ('co_chair', 'program_chair'));
$$;
revoke all on function app_private.can_edit_review_roster(integer, text) from public, anon, authenticated;
grant execute on function app_private.can_edit_review_roster(integer, text) to authenticated;
alter policy committee_insert on public.review_committee
  with check (app_private.can_edit_review_roster(edition_year, committee_role));
alter policy committee_update on public.review_committee
  using (app_private.can_edit_review_roster(edition_year, committee_role))
  with check (app_private.can_edit_review_roster(edition_year, committee_role));

-- Resolve authenticated addresses live so an entry made before signup becomes assignable.
create function app_private.review_desk_pool_accounts()
returns table(roster_id uuid, account_id uuid, affiliation text, expertise_tracks text[])
language sql stable security definer set search_path = '' as $$
  select distinct on (c.id) c.id, p.user_id, p.affiliation, p.expertise_tracks
  from public.review_committee c
  join auth.users u on lower(u.email) = c.email and u.email_confirmed_at is not null
  join public.profiles p on p.user_id = u.id
  where app_private.review_desk_role() in ('chair', 'co_chair', 'program_chair')
    and c.edition_year = app_private.current_edition_year()
  order by c.id, p.user_id;
$$;
revoke all on function app_private.review_desk_pool_accounts() from public, anon, authenticated;
grant execute on function app_private.review_desk_pool_accounts() to authenticated;

create function public.review_desk_pool_accounts()
returns table(roster_id uuid, account_id uuid, affiliation text, expertise_tracks text[])
language sql stable security invoker set search_path = '' as $$
  select * from app_private.review_desk_pool_accounts();
$$;
revoke all on function public.review_desk_pool_accounts() from public, anon, authenticated;
grant execute on function public.review_desk_pool_accounts() to authenticated;

create or replace function app_private.check_field_reviewer() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p public.papers; entry public.review_committee;
begin
  select * into p from public.papers where id = new.paper_id for no key update;
  select c.* into entry from public.review_committee c
    join auth.users u on lower(u.email) = c.email
    where c.edition_year = p.edition_year and c.track = p.track
      and c.committee_role = 'reviewer' and c.active
      and u.id = new.reviewer_id and u.email_confirmed_at is not null
    for no key update of c;
  if entry.id is null then raise exception 'Active field reviewer membership required'; end if;
  if app_private.paper_review_conflict(p, new.reviewer_id) then
    raise exception 'Reviewer has a conflict for this paper';
  end if;
  if entry.user_id is distinct from new.reviewer_id then
    update public.review_committee set user_id = new.reviewer_id where id = entry.id;
  end if;
  return new;
end;
$$;

-- Keep the RPC atomic and give delegates no general update access to papers or reviews.
create function app_private.assign_paper_reviewer(
  p_paper_id uuid, p_reviewer_id uuid, p_replace_review_id uuid, p_reason text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare p public.papers; saved uuid;
begin
  if not app_private.can_manage_paper_reviews(p_paper_id) then
    raise exception 'Review assignment permission required';
  end if;
  select * into p from public.papers where id = p_paper_id for no key update;
  if p.id is null or p.status not in ('submitted', 'under_review')
    or not app_private.can_manage_paper_reviews(p.id) then
    raise exception 'Paper is not assignable';
  end if;
  if p_replace_review_id is not null then
    if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 1000 then
      raise exception 'A replacement reason of 5 to 1000 characters is required';
    end if;
    update public.reviews set revoked_at = now(), revoked_by = auth.uid(), revocation_reason = btrim(p_reason)
      where id = p_replace_review_id and paper_id = p.id
        and manuscript_submitted_at = p.submitted_at and revoked_at is null;
    if not found then raise exception 'Assignment changed; refresh the paper'; end if;
  end if;
  insert into public.reviews(paper_id, reviewer_id) values (p.id, p_reviewer_id) returning id into saved;
  if p.status = 'submitted' then
    update public.papers set status = 'under_review' where id = p.id;
  end if;
  return saved;
end;
$$;
revoke all on function app_private.assign_paper_reviewer(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function app_private.assign_paper_reviewer(uuid, uuid, uuid, text) to authenticated;

create or replace function public.chair_assign_reviewer(
  p_paper_id uuid, p_reviewer_id uuid, p_replace_review_id uuid default null, p_reason text default ''
) returns uuid
language sql security invoker set search_path = '' as $$
  select app_private.assign_paper_reviewer(p_paper_id, p_reviewer_id, p_replace_review_id, p_reason);
$$;

create or replace function app_private.guard_review_assignment() returns trigger
language plpgsql set search_path='' as $$
declare p public.papers; active_count integer;
begin
  select * into p from public.papers where id=new.paper_id for no key update;
  if not app_private.can_manage_paper_reviews(new.paper_id) or p.id is null or p.edition_year<>app_private.current_edition_year()
    or p.status not in ('submitted','under_review') or p.submitted_at is null then raise exception 'Only chairs can assign submitted current papers'; end if;
  if new.revoked_at is not null or new.revoked_by is not null or new.revocation_reason<>'' then raise exception 'New assignments cannot be revoked'; end if;
  new.manuscript_submitted_at:=p.submitted_at;
  select count(*) into active_count from public.reviews where paper_id=p.id and manuscript_submitted_at=p.submitted_at and revoked_at is null and review_state<>'declined';
  if active_count>=2 then raise exception 'At most two active reviewers may be assigned'; end if;
  return new;
end; $$;

-- A delegated operator who is also a reviewer still cannot revoke via the reviewer policy.
alter policy reviews_reviewer_update on public.reviews
  with check (reviewer_id = (select auth.uid()) and revoked_at is null);

create or replace function app_private.guard_review_update() returns trigger
language plpgsql set search_path='' as $$
declare p public.papers;
begin
  if new.id<>old.id or new.paper_id<>old.paper_id or new.reviewer_id<>old.reviewer_id or new.assigned_at is distinct from old.assigned_at
    or new.manuscript_submitted_at is distinct from old.manuscript_submitted_at then raise exception 'Review assignment cannot be changed'; end if;
  select * into p from public.papers where id=new.paper_id;
  if old.revoked_at is not null then raise exception 'Revoked assignments are read only'; end if;
  if p.submitted_at is distinct from old.manuscript_submitted_at then raise exception 'Previous manuscript reviews are read only'; end if;
  if new.revoked_at is distinct from old.revoked_at or new.revoked_by is distinct from old.revoked_by or new.revocation_reason is distinct from old.revocation_reason then
    if not app_private.can_manage_paper_reviews(old.paper_id) or new.revoked_at is null or p.status not in ('submitted','under_review')
      or (to_jsonb(new)-array['revoked_at','revoked_by','revocation_reason']) is distinct from (to_jsonb(old)-array['revoked_at','revoked_by','revocation_reason'])
      then raise exception 'Only chairs can revoke an assignment without editing its review'; end if;
    new.revoked_by:=auth.uid(); new.revoked_at:=now(); return new;
  end if;
  if auth.uid() is distinct from old.reviewer_id or p.status<>'under_review' then raise exception 'Only the assigned reviewer can submit a review'; end if;
  if old.review_state='declined' then raise exception 'Declined review assignments cannot be edited'; end if;
  if old.review_state='submitted' and new.review_state in ('assigned','draft') then raise exception 'Submitted reviews cannot return to draft'; end if;
  if new.review_state='declined' then
    if btrim(new.decline_reason)='' then raise exception 'A conflict reason is required'; end if;
    new.recommendation:=null; new.comments:=''; new.conflict_confirmed:=false; new.submitted_at:=null; new.declined_at:=now();
  else
    if not app_private.review_window_open(p.id,old.manuscript_submitted_at) then raise exception 'Review submission is closed'; end if;
    if new.decline_reason<>'' then raise exception 'Conflict reasons are only for declined assignments'; end if;
    new.declined_at:=null;
    if new.review_state='submitted' then
      if new.recommendation is null or btrim(new.comments)='' or not new.conflict_confirmed then raise exception 'Recommendation, comment and conflict confirmation are required'; end if;
      new.submitted_at:=now();
    else
      if new.recommendation is not null then raise exception 'Recommendations must be submitted'; end if;
      new.submitted_at:=null;
    end if;
  end if;
  return new;
end; $$;

create or replace function app_private.guard_paper_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'submitted' and new.status = 'under_review'
    and app_private.can_manage_paper_reviews(old.id)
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

-- Assignment-only operators can track their reviewer invitations.
create or replace function app_private.review_email_status(p_id uuid) returns table(
  id uuid,kind text,status text,recipient_email text,attempts integer,created_at timestamptz,sent_at timestamptz,last_error text,enabled boolean,
  delivery_state text,delivery_at timestamptz)
language plpgsql security definer set search_path='' as $$
declare can_read_all boolean := app_private.is_chair() or app_private.is_paper_editor(p_id);
begin
  if auth.uid() is null or not (can_read_all or app_private.can_manage_paper_reviews(p_id)) then
    raise exception 'Editorial permission required';
  end if;
  return query select q.id,q.kind,q.status,q.recipient_email,q.attempts,q.created_at,q.sent_at,
    coalesce(nullif(q.last_error,''),nullif(c.last_error,''),''),c.enabled and (q.kind<>'review_submitted' or c.review_submitted_enabled)
      and (q.kind not in ('paper_submitted','paper_resubmitted') or c.paper_submitted_enabled)
      and (q.kind not in ('author_submission_receipt','author_resubmission_receipt') or c.author_receipt_enabled),
    q.delivery_state,q.delivery_at
    from app_private.review_email_outbox q cross join app_private.review_email_config c
    where q.paper_id=p_id and (can_read_all or q.kind='reviewer_assignment') order by q.created_at desc,q.id limit 100;
end; $$;
