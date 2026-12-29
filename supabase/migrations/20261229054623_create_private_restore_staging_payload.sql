CREATE TABLE IF NOT EXISTS app_private.restore_staging_payload (
  restore_key text PRIMARY KEY,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE app_private.restore_staging_payload FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE app_private.restore_staging_payload TO service_role;
INSERT INTO app_private.restore_staging_payload(restore_key, payload)
VALUES ('original-event-import-20261229', '{}'::jsonb)
ON CONFLICT (restore_key) DO UPDATE
  SET payload = '{}'::jsonb, created_at = now();