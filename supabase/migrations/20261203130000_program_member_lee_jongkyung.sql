-- Operator request 2026-12-03: add 이종경 (한양여자대학교 산학협력단장) as 학술위원.
-- Email from the operator's contacts. The roster email links the account at sign-up or invite
-- (app_private.link_committee_on_verify); access still requires a verified email.
insert into app_private.committee_roster
  (edition_year, staff_role, full_name, affiliation, sort_order, invited_email, invited_at)
values (2026, 'program_member', '이종경', '한양여자대학교', 53, 'jklee@hywoman.ac.kr', now())
on conflict (edition_year, staff_role, full_name, affiliation) do nothing;
