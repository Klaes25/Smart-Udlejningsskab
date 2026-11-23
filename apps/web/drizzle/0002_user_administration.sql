ALTER TYPE "public"."event_type" ADD VALUE 'user_created';--> statement-breakpoint
ALTER TYPE "public"."event_type" ADD VALUE 'user_updated';--> statement-breakpoint
ALTER TYPE "public"."event_type" ADD VALUE 'user_activated';--> statement-breakpoint
ALTER TYPE "public"."event_type" ADD VALUE 'user_deactivated';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
GRANT INSERT (name, email), UPDATE (name, email, email_verified, active, updated_at) ON users TO skab_app;
--> statement-breakpoint
GRANT INSERT (user_id, account_id, provider_id, password) ON auth_accounts TO skab_app;
--> statement-breakpoint
ALTER TABLE auth_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY auth_accounts_runtime_read ON auth_accounts FOR SELECT TO skab_app USING (true);
--> statement-breakpoint
CREATE POLICY auth_accounts_runtime_insert ON auth_accounts FOR INSERT TO skab_app WITH CHECK (
  provider_id = 'credential' AND account_id = user_id::text AND password IS NOT NULL
  AND EXISTS (SELECT 1 FROM users WHERE users.id = auth_accounts.user_id AND users.role = 'borrower')
);
--> statement-breakpoint
CREATE FUNCTION public.require_active_session_user() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  -- Serialize a session insert with a concurrent account status update.
  PERFORM 1 FROM public.users WHERE id = NEW.user_id AND active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session requires an active account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER auth_sessions_require_active_user
BEFORE INSERT ON auth_sessions FOR EACH ROW EXECUTE FUNCTION public.require_active_session_user();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.require_active_session_user() FROM PUBLIC;
