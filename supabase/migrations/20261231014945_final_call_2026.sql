-- Final Call for the current 2026 edition. Notification is not the review cutoff.
do $change$
declare
  settings public.conference_settings%rowtype;
  old_notice constant text := '원고 접수 마감이 2026년 12월 31일(목) 18:00(KST)로 연장되었습니다. 채택·수정 요청은 2027년 1월 4일(월)에 안내합니다.';
  new_notice constant text := '[Final Call] 원고 접수 마감을 2027년 1월 2일(토) 18:00(KST)까지 연장합니다. 채택·수정 요청은 1월 7일(목)에 통보합니다. 일반 참가신청은 1월 11일(월) 18:00, 최종 발표자 등록은 1월 13일(수) 18:00에 마감합니다(한국시간).';
  presenter_deadline constant timestamptz := '2027-01-13 18:00+09';
begin
  perform 1 from public.conference_editions
    where year = 2026 and status = 'current' for update;
  if not found then return; end if;

  select * into strict settings from public.conference_settings
    where edition_year = 2026 for update;
  if settings.submission_deadline = timestamptz '2027-01-02 18:00+09'
     and settings.registration_deadline = timestamptz '2027-01-11 18:00+09'
     and settings.final_deadline = presenter_deadline
     and settings.notice = new_notice then
    return;
  end if;

  -- The deployed edition already has the presenter cutoff. Fresh installs lack it.
  if settings.submission_deadline is distinct from timestamptz '2026-12-31 18:00+09'
     or settings.registration_deadline is distinct from timestamptz '2027-01-05 18:00+09'
     or coalesce(settings.final_deadline, presenter_deadline) <> presenter_deadline
     or settings.notice is distinct from old_notice then
    raise exception 'Unexpected 2026 deadlines or notice. Check the current settings.';
  end if;

  update public.conference_settings
    set submission_deadline = timestamptz '2027-01-02 18:00+09',
        registration_deadline = timestamptz '2027-01-11 18:00+09',
        final_deadline = presenter_deadline,
        notice = new_notice
    where edition_year = 2026;
end;
$change$;
