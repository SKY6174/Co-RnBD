-- Only the current 2026 edition. Keep every stage switch and all later deadlines intact.
-- A fresh install has no initial deadlines and only the campus name.
do $change$
declare
  edition public.conference_editions%rowtype;
  settings public.conference_settings%rowtype;
  new_venue constant text := '울산과학대학교 동부캠퍼스(행정본관, 1대학관)';
  new_notice constant text := '원고 접수 마감이 2026년 12월 31일(목) 18:00(KST)로 연장되었습니다. 채택·수정 요청은 2027년 1월 4일(월)에 안내합니다.';
begin
  select * into edition from public.conference_editions
    where year = 2026 and status = 'current' for update;
  if not found then return; end if;
  select * into strict settings from public.conference_settings
    where edition_year = 2026 for update;

  if edition.venue = new_venue and settings.notice = new_notice
     and settings.submission_deadline = timestamptz '2026-12-31 18:00+09'
     and settings.review_deadline = timestamptz '2027-01-04 12:00+09' then
    return;
  end if;

  if not coalesce((
      edition.venue = '울산과학대학교 동부캠퍼스 행정본관 4층'
      and settings.notice = '원고 접수 중입니다. 원고 접수 마감은 2026년 12월 21일 18:00(KST, 가안)입니다.'
      and settings.submission_deadline = timestamptz '2026-12-21 18:00+09'
      and settings.review_deadline = timestamptz '2026-12-30 18:00+09'
    ) or (
      edition.venue = '울산과학대학교 동부캠퍼스'
      and settings.notice = '투고 접수 일정은 확정 후 안내합니다.'
      and settings.submission_deadline is null and settings.review_deadline is null
    ), false) then
    raise exception 'Unexpected 2026 venue, notice or deadlines. Check the current settings.';
  end if;

  update public.conference_editions set venue = new_venue where year = 2026;
  update public.conference_settings
    set submission_deadline = timestamptz '2026-12-31 18:00+09',
        review_deadline = timestamptz '2027-01-04 12:00+09',
        notice = new_notice
    where edition_year = 2026;
end;
$change$;
