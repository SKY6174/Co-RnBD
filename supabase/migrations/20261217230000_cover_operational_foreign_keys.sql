-- Small private tables. Fail quickly instead of waiting behind a busy writer.
set local lock_timeout = '2s';

create index announcements_created_by_idx
  on app_private.announcements (created_by);
create index announcements_confirmed_by_idx
  on app_private.announcements (confirmed_by);
create index checkin_points_created_by_idx
  on app_private.checkin_points (created_by);
create index checkin_scans_scanned_by_idx
  on app_private.checkin_scans (scanned_by);
create index conference_staff_edition_year_idx
  on app_private.conference_staff (edition_year);
