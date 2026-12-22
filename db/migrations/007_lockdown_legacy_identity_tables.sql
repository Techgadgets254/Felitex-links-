-- fleitexLink Migration 007: Lock down unused legacy identity tables.
-- The active application authenticates through auth_accounts/auth_sessions.
-- users/administrators are retained for historical FK compatibility but are empty
-- and are not part of the current auth flow. Fail closed until a deliberate migration.
-- The normal application role must not modify the migration ledger.

BEGIN;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;
ALTER TABLE public.administrators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.administrators FORCE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.users FROM fleitexlink_vercel;
REVOKE ALL PRIVILEGES ON TABLE public.administrators FROM fleitexlink_vercel;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.schema_migrations FROM fleitexlink_vercel;

INSERT INTO public.schema_migrations (version)
VALUES ('007_lockdown_legacy_identity_tables')
ON CONFLICT (version) DO NOTHING;

COMMIT;
