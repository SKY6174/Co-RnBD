-- These small indexes have no scans or constraint dependencies. Abort on contention.
set local lock_timeout = '2s';

-- A fixed paper_id permits a backward scan of the existing UNIQUE (paper_id, version).
drop index public.paper_files_paper_version_idx restrict;

-- The chair desk counts all accepted papers, including unassigned ones.
drop index public.papers_edition_assigned_session_idx restrict;

-- Feedback filters lower(recipient_email) and status, not the raw email column.
drop index app_private.review_email_recipient_email_idx restrict;
