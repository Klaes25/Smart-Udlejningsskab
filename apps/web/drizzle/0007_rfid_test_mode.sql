ALTER TABLE "rfid_tags" ADD COLUMN "released_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "rfid_one_reserved_tag_per_digest" ON "rfid_tags" USING btree ("digest") WHERE "rfid_tags"."released_at" is null;--> statement-breakpoint
ALTER TABLE "rfid_tags" DROP CONSTRAINT "rfid_tags_digest_unique";--> statement-breakpoint
ALTER TABLE "rfid_tags" ADD CONSTRAINT "rfid_tag_released_revoked" CHECK ("rfid_tags"."released_at" is null or "rfid_tags"."state" = 'revoked');--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_rfid_card_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.digest IS DISTINCT FROM OLD.digest THEN
    RAISE EXCEPTION 'RFID assignment identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW.released_at IS DISTINCT FROM OLD.released_at
    OR (NEW.state IS DISTINCT FROM OLD.state AND (OLD.state = 'revoked' OR NEW.state = 'active')) THEN
    -- Only the owner-scoped test function can make these transitions for the runtime role.
    IF current_user <> pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = TG_RELID))
      OR current_setting('skab.rfid_test_mode', true) IS DISTINCT FROM 'true'
      OR OLD.state <> 'revoked' OR OLD.released_at IS NOT NULL
      OR NOT ((NEW.state = 'active' AND NEW.released_at IS NULL)
           OR (NEW.state = 'revoked' AND NEW.released_at IS NOT NULL)) THEN
      RAISE EXCEPTION 'RFID card history is protected' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION public.transition_rfid_test_card(actor_id uuid, borrower_id uuid, tag_id uuid, intent text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF current_setting('skab.rfid_test_mode', true) IS DISTINCT FROM 'true'
    OR intent IS NULL OR intent NOT IN ('reactivate', 'release') THEN
    RETURN 'denied';
  END IF;

  -- Shared with account mutations, job creation, and scan acceptance.
  PERFORM pg_advisory_xact_lock(180309471);
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = actor_id AND role = 'admin' AND active) THEN
    RETURN 'denied';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = borrower_id AND role = 'borrower')
    OR NOT EXISTS (
      SELECT 1 FROM public.rfid_tags
      WHERE id = tag_id AND user_id = borrower_id AND state = 'revoked' AND released_at IS NULL
    ) THEN
    RETURN 'unavailable';
  END IF;

  IF intent = 'reactivate' AND (
    NOT EXISTS (SELECT 1 FROM public.users WHERE id = borrower_id AND active)
    OR EXISTS (SELECT 1 FROM public.rfid_tags WHERE user_id = borrower_id AND state <> 'revoked')
  ) THEN
    RETURN 'blocked';
  END IF;

  UPDATE public.rfid_tags
  SET state = CASE WHEN intent = 'reactivate' THEN 'active'::public.rfid_tag_state ELSE state END,
      released_at = CASE WHEN intent = 'release' THEN clock_timestamp() ELSE released_at END
  WHERE id = tag_id AND user_id = borrower_id AND state = 'revoked' AND released_at IS NULL;
  IF NOT FOUND THEN
    RETURN 'unavailable';
  END IF;

  INSERT INTO public.events (type, object_id, user_id, description)
  VALUES ('rfid_card_state', borrower_id, actor_id,
    CASE WHEN intent = 'reactivate' THEN 'RFID-brik genaktiveret i testtilstand'
         ELSE 'RFID-brik frigivet til genregistrering i testtilstand' END
    || ' (' || tag_id::text || ')');
  RETURN 'ok';
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.transition_rfid_test_card(uuid, uuid, uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.transition_rfid_test_card(uuid, uuid, uuid, text) TO skab_app;
