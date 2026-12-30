-- Keep a ready-made copy of each snapshot without plannedActivities.
--
-- The API used to select 17 separate payload->key fields. PostgreSQL has to unpack the
-- whole compressed payload again for every one of those fields, which exhausted the
-- database CPU and ended in "canceling statement due to statement timeout" at 30 users.
-- Reading this single column unpacks one smaller value instead.
--
-- The column is generated, so existing rows, new saves and resets are all covered.
alter table public.state_revisions
  add column if not exists payload_core jsonb
  generated always as (payload - 'plannedActivities'::text) stored;

-- Let the REST API see the new column immediately.
notify pgrst, 'reload schema';
