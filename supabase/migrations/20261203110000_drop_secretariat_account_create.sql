-- Operator decision 2026-12-03: secretariat accounts are not created by the chair.
-- Every committee member, the secretariat included, signs up and verifies their own email;
-- the recorded roster email then links automatically (app_private.link_committee_on_verify).
-- The three accounts made with this function were deleted on 2026-12-03 before this migration.
drop function if exists public.chair_create_committee_account(uuid);

notify pgrst, 'reload schema';
