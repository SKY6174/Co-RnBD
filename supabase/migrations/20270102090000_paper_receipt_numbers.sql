-- A permanent per-edition receipt number for each received paper (접수 연번).
-- It is assigned at the first submission, kept through resubmission or withdrawal,
-- and never reused after a deletion. Drafts have none.
set local lock_timeout = '5s';

alter table public.papers add column receipt_no integer;
comment on column public.papers.receipt_no is '접수 연번: first-submission order within the edition; system-assigned and immutable';

-- The counter row serializes concurrent first submissions within an edition.
create table app_private.paper_receipt_counters (
  edition_year integer primary key references public.conference_editions(year),
  last_no integer not null check (last_no > 0)
);
alter table app_private.paper_receipt_counters enable row level security;
revoke all on app_private.paper_receipt_counters from public, anon, authenticated, service_role;
create policy deny_direct_access on app_private.paper_receipt_counters as restrictive
  for all to public using (false) with check (false);

-- Number existing papers by their first recorded submission. User triggers are paused only
-- inside this transaction: numbering is not an edit, so it must not touch updated_at,
-- notify anyone, or be refused for an archived edition.
alter table public.papers disable trigger user;
with numbered as (
  select p.id, row_number() over (
    partition by p.edition_year
    order by coalesce(first_event.at, p.submitted_at), p.created_at, p.id
  ) as n
  from public.papers p
  cross join lateral (
    select min(e.created_at) as at from public.paper_events e
    where e.paper_id = p.id and e.action = 'paper_submitted'
  ) first_event
  where p.submitted_at is not null and p.status <> 'draft'
)
update public.papers p set receipt_no = numbered.n from numbered where numbered.id = p.id;
alter table public.papers enable trigger user;

insert into app_private.paper_receipt_counters (edition_year, last_no)
  select edition_year, max(receipt_no) from public.papers where receipt_no is not null group by edition_year;

alter table public.papers
  add constraint papers_receipt_no_key unique (edition_year, receipt_no),
  add constraint papers_receipt_no_positive check (receipt_no > 0);

create function app_private.assign_paper_receipt_no() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Ignore any value supplied by a client, whatever its role.
  new.receipt_no := case when tg_op = 'UPDATE' then old.receipt_no end;
  if new.receipt_no is null and new.status <> 'draft' and new.submitted_at is not null then
    insert into app_private.paper_receipt_counters as c (edition_year, last_no)
      values (new.edition_year, 1)
      on conflict (edition_year) do update set last_no = c.last_no + 1
      returning c.last_no into new.receipt_no;
  end if;
  return new;
end;
$$;
revoke all on function app_private.assign_paper_receipt_no() from public, anon, authenticated, service_role;
-- BEFORE triggers run by name: this must follow guard_paper_update, which sets submitted_at.
create trigger set_paper_receipt_no before insert or update on public.papers
  for each row execute function app_private.assign_paper_receipt_no();

-- Expose the number in the logged staff list. The access check, row scope and audit are
-- unchanged; a new result column requires recreating the wrapper and its implementation.
drop function public.staff_list_submissions(integer);
drop function app_private.rpc_staff_list_submissions(integer);

create function app_private.rpc_staff_list_submissions(p_year integer)
returns table (paper_no text, title text, track text, paper_type text, preferred_presentation text, status text,
  submitted_at timestamptz, submitter_name text, submitter_affiliation text, submitter_email text, authors text,
  reviewers_assigned integer, reviews_submitted integer, final_presentation text, receipt_no integer)
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if app_private.staff_access_role(p_year) is null then raise exception 'Staff list access required'; end if;
  return query
    select upper(left(x.id::text, 8)), x.title, x.track, x.paper_type, x.preferred_presentation, x.status, x.submitted_at,
      p.full_name, p.affiliation, p.email,
      (select string_agg(a.full_name || coalesce(' (' || nullif(btrim(a.affiliation), '') || ')', ''), ', ' order by a.sort_order)
        from public.paper_authors a where a.paper_id = x.id),
      progress.assigned, progress.submitted,
      case when x.status = 'accepted' then x.final_presentation end,
      x.receipt_no
    from public.papers x
    left join public.profiles p on p.user_id = x.owner_id
    cross join lateral (
      select count(*)::integer as assigned,
        (count(*) filter (where v.review_state = 'submitted'))::integer as submitted
      from public.reviews v
      where v.paper_id = x.id and v.revoked_at is null
        and v.manuscript_submitted_at = x.submitted_at and v.review_state <> 'declined'
    ) progress
    where x.edition_year = p_year and x.status <> 'draft' and x.submitted_at is not null
    order by x.submitted_at nulls last, x.created_at, x.id;
  get diagnostics n = row_count;
  perform app_private.log_staff_access(p_year, 'submissions', n);
end; $$;
revoke all on function app_private.rpc_staff_list_submissions(integer) from public, anon, authenticated, service_role;
grant execute on function app_private.rpc_staff_list_submissions(integer) to authenticated;

create function public.staff_list_submissions(p_year integer)
returns table (paper_no text, title text, track text, paper_type text, preferred_presentation text, status text,
  submitted_at timestamptz, submitter_name text, submitter_affiliation text, submitter_email text, authors text,
  reviewers_assigned integer, reviews_submitted integer, final_presentation text, receipt_no integer)
language sql volatile security invoker set search_path = ''
begin atomic
  select * from app_private.rpc_staff_list_submissions(p_year);
end;
revoke all on function public.staff_list_submissions(integer) from public, anon, authenticated, service_role;
grant execute on function public.staff_list_submissions(integer) to authenticated;
notify pgrst, 'reload schema';
