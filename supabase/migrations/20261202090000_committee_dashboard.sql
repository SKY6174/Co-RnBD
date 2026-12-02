-- Committee work menu on 마이페이지 (operator request 2026-12-02).
--
-- The 2026 organizing committee (공동위원장, 조직위원장, 조직위원, 학술위원장, 학술위원, 사무국)
-- sees paper status (submission, review) and registration status (student, faculty, industry,
-- other) from 마이페이지.
--
-- Security model
-- * The roster below names the committee but grants nothing by itself: a name is not proof of
--   identity. Access starts only after the chair links a roster entry to a verified account email
--   (public.chair_link_committee), which writes the same expiring, revocable app_private grant as
--   public.chair_grant_staff.
-- * Three roles are added: co_chair, organizing_member, program_member.
-- * Every committee role may read public.committee_dashboard: aggregate counts only, no names,
--   emails, titles or review text.
-- * Personal lists (staff_list_* on 운영 현황) stay limited to the chair, co_chair,
--   organizing_chair, program_chair and secretariat. organizing_member and program_member get
--   counts only (data minimization).

alter table app_private.conference_staff drop constraint conference_staff_staff_role_check;
alter table app_private.conference_staff add constraint conference_staff_staff_role_check check (staff_role in (
  'co_chair', 'organizing_chair', 'organizing_member', 'program_chair', 'program_member', 'secretariat'));

-- Any active committee role ('chair' for chairs), null when there is none.
create function app_private.committee_access_role(p_year integer) returns text
language sql stable security definer set search_path = '' as $$
  select case when app_private.is_chair() then 'chair' else (
    select s.staff_role from app_private.conference_staff s join auth.users u on u.id = s.user_id
    where s.user_id = auth.uid() and s.edition_year = p_year and s.revoked_at is null
      and now() < s.expires_at and u.email_confirmed_at is not null
    limit 1) end;
$$;
revoke all on function app_private.committee_access_role(integer) from public, anon, authenticated;

-- Personal-list access: unchanged for the existing roles, extended to co_chair only.
create or replace function app_private.staff_access_role(p_year integer) returns text
language sql stable security definer set search_path = '' as $$
  select r from (select app_private.committee_access_role(p_year) as r) x
  where r in ('chair', 'co_chair', 'organizing_chair', 'program_chair', 'secretariat');
$$;
revoke all on function app_private.staff_access_role(integer) from public, anon, authenticated;

create table app_private.committee_roster (
  id uuid primary key default gen_random_uuid(),
  edition_year integer not null references public.conference_editions(year),
  staff_role text not null check (staff_role in (
    'co_chair', 'organizing_chair', 'organizing_member', 'program_chair', 'program_member', 'secretariat')),
  full_name text not null check (btrim(full_name) <> ''),
  affiliation text not null default '',
  sort_order integer not null default 0,
  user_id uuid references auth.users(id) on delete set null,
  unique (edition_year, staff_role, full_name, affiliation)
);
create index committee_roster_year_idx on app_private.committee_roster(edition_year, sort_order);
create index committee_roster_user_idx on app_private.committee_roster(user_id);
alter table app_private.committee_roster enable row level security;
revoke all on app_private.committee_roster from public, anon, authenticated, service_role;

insert into app_private.committee_roster (edition_year, staff_role, full_name, affiliation, sort_order) values
  (2026, 'co_chair', '송경영', '울산과학대학교', 10),
  (2026, 'co_chair', '권도희', '연성대학교', 11),
  (2026, 'co_chair', '윤우영', '계명문화대학교', 12),
  (2026, 'organizing_chair', '임준우', '경남정보대학교', 20),
  (2026, 'organizing_chair', '김경화', '동의과학대학교', 21),
  (2026, 'organizing_chair', '박동열', '한국직업능력연구원', 22),
  (2026, 'organizing_chair', '변창우', '인하공업전문대학', 23),
  (2026, 'organizing_member', '김영진', '조선이공대학교', 30),
  (2026, 'organizing_member', '박민석', '대림대학교', 31),
  (2026, 'program_chair', '박민규', '영남이공대학교', 40),
  (2026, 'program_chair', '이병규', '한국전문대학교육협의회, 동의과학대학교', 41),
  (2026, 'program_chair', '이윤기', 'HD현대이엔티', 42),
  (2026, 'program_member', '정도관', '동양미래대학교', 50),
  (2026, 'program_member', '최준호', '아주자동차대학교', 51),
  (2026, 'program_member', '민병문', '인하공업전문대학', 52),
  (2026, 'secretariat', '이동은', '울산과학대학교', 60),
  (2026, 'secretariat', '심현미', '울산과학대학교', 61),
  (2026, 'secretariat', '이은주', '울산과학대학교', 62);

-- Grants accept the new roles (same rules as before otherwise).
create or replace function public.chair_grant_staff(p_year integer, p_email text, p_role text, p_expires_at timestamptz default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare target uuid; event_end date; expiry timestamptz; saved uuid;
begin
  if auth.uid() is null or not app_private.is_chair() then raise exception 'Chair permission required'; end if;
  if p_role not in ('co_chair', 'organizing_chair', 'organizing_member', 'program_chair', 'program_member', 'secretariat') then
    raise exception 'Unknown staff role';
  end if;
  select end_date into event_end from public.conference_editions where year = p_year;
  if event_end is null then raise exception 'Unknown conference year'; end if;
  select id into target from auth.users where lower(email) = lower(btrim(p_email)) and email_confirmed_at is not null;
  if target is null then raise exception 'No verified account with this email. Ask the person to sign up and verify first.'; end if;
  expiry := coalesce(p_expires_at, ((event_end + 30)::timestamp at time zone 'Asia/Seoul'));
  if expiry <= now() or expiry > ((event_end + 180)::timestamp at time zone 'Asia/Seoul') then
    raise exception 'Expiry must be in the future and within 180 days after the conference';
  end if;
  update app_private.conference_staff set revoked_at = now(), revoked_by = auth.uid()
    where user_id = target and edition_year = p_year and revoked_at is null;
  insert into app_private.conference_staff (user_id, edition_year, staff_role, granted_by, expires_at)
    values (target, p_year, p_role, auth.uid(), expiry) returning id into saved;
  return saved;
end; $$;

-- Chair: roster with link state.
create function public.chair_list_committee(p_year integer)
returns table (id uuid, staff_role text, full_name text, affiliation text, linked_email text,
  account_name text, active boolean, expires_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not app_private.is_chair() then raise exception 'Chair permission required'; end if;
  return query
    select r.id, r.staff_role, r.full_name, r.affiliation, lower(u.email), p.full_name,
      s.id is not null, s.expires_at
    from app_private.committee_roster r
    left join auth.users u on u.id = r.user_id
    left join public.profiles p on p.user_id = r.user_id
    left join lateral (
      select c.id, c.expires_at from app_private.conference_staff c
      where c.user_id = r.user_id and c.edition_year = r.edition_year and c.staff_role = r.staff_role
        and c.revoked_at is null and now() < c.expires_at
      limit 1) s on true
    where r.edition_year = p_year
    order by r.sort_order, r.full_name;
end; $$;

-- Chair: link a roster entry to a verified account and grant its role.
create function public.chair_link_committee(p_roster_id uuid, p_email text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare entry app_private.committee_roster; target uuid; saved uuid;
begin
  if auth.uid() is null or not app_private.is_chair() then raise exception 'Chair permission required'; end if;
  select * into entry from app_private.committee_roster where id = p_roster_id;
  if entry.id is null then raise exception 'Committee member not found'; end if;
  select id into target from auth.users where lower(email) = lower(btrim(p_email)) and email_confirmed_at is not null;
  if target is null then raise exception 'No verified account with this email. Ask the person to sign up and verify first.'; end if;
  if exists (select 1 from app_private.committee_roster
    where edition_year = entry.edition_year and user_id = target and id <> entry.id) then
    raise exception 'This account is already linked to another committee member';
  end if;
  if entry.user_id is not null and entry.user_id <> target then
    update app_private.conference_staff set revoked_at = now(), revoked_by = auth.uid()
      where user_id = entry.user_id and edition_year = entry.edition_year and staff_role = entry.staff_role and revoked_at is null;
  end if;
  saved := public.chair_grant_staff(entry.edition_year, p_email, entry.staff_role, null);
  update app_private.committee_roster set user_id = target where id = entry.id;
  return saved;
end; $$;

-- Member: my committee role for a year (no data).
create function public.committee_my_access(p_year integer)
returns table (staff_role text, expires_at timestamptz, can_view_lists boolean)
language sql stable security definer set search_path = '' as $$
  select app_private.committee_access_role(p_year),
    (select s.expires_at from app_private.conference_staff s
      where s.user_id = auth.uid() and s.edition_year = p_year and s.revoked_at is null and now() < s.expires_at limit 1),
    app_private.staff_access_role(p_year) is not null
  where app_private.committee_access_role(p_year) is not null;
$$;

-- Member: aggregate paper and registration counts. No personal data, so no access log entry.
create function public.committee_dashboard(p_year integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare papers jsonb; registrations jsonb;
begin
  if app_private.committee_access_role(p_year) is null then raise exception 'Committee access required'; end if;

  with current_papers as (
    select x.status, x.track, x.preferred_presentation, progress.assigned, progress.submitted
    from public.papers x
    cross join lateral (
      select count(*)::integer as assigned,
        (count(*) filter (where v.review_state = 'submitted'))::integer as submitted
      from public.reviews v
      where v.paper_id = x.id and v.revoked_at is null
        and v.manuscript_submitted_at = x.submitted_at and v.review_state <> 'declined'
    ) progress
    where x.edition_year = p_year and x.status <> 'draft'
  ), staged as (
    select *, case
      when status = 'withdrawn' then 'withdrawn'
      when status in ('revision', 'accepted', 'rejected') then 'decided'
      when submitted >= 2 then 'deciding'
      when assigned > 0 then 'reviewing'
      else 'waiting' end as stage
    from current_papers
  )
  select jsonb_build_object(
    'total', count(*),
    'active', count(*) filter (where status <> 'withdrawn'),
    'by_status', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) n from staged group by 1) s), '{}'),
    'by_stage', coalesce((select jsonb_object_agg(stage, n) from (select stage, count(*) n from staged group by 1) s), '{}'),
    'by_track', coalesce((select jsonb_object_agg(track, n) from (
      select track, count(*) n from staged where status <> 'withdrawn' group by 1) s), '{}'),
    'reviews_assigned', coalesce(sum(assigned) filter (where status <> 'withdrawn'), 0),
    'reviews_submitted', coalesce(sum(submitted) filter (where status <> 'withdrawn'), 0)
  ) into papers from staged;

  select jsonb_build_object(
    'total', count(*),
    'active', count(*) filter (where r.status <> 'cancelled'),
    'by_status', coalesce((select jsonb_object_agg(status, n) from (
      select status, count(*) n from public.attendee_registrations where edition_year = p_year group by 1) s), '{}'),
    'by_category', coalesce((select jsonb_object_agg(category, jsonb_build_object('active', active, 'confirmed', confirmed)) from (
      select category, count(*) filter (where status <> 'cancelled') active, count(*) filter (where status = 'confirmed') confirmed
      from public.attendee_registrations where edition_year = p_year group by 1) s), '{}')
  ) into registrations
  from public.attendee_registrations r where r.edition_year = p_year;

  return jsonb_build_object('papers', papers, 'registrations', registrations, 'generated_at', now());
end; $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.chair_grant_staff(integer, text, text, timestamptz)', 'public.chair_list_committee(integer)',
    'public.chair_link_committee(uuid, text)', 'public.committee_my_access(integer)',
    'public.committee_dashboard(integer)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
