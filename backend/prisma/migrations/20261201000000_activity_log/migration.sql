-- Activity log (issue #4): an append-only audit trail of every account's actions.

-- CreateTable
CREATE TABLE "activity_log" (
    "id" BIGSERIAL NOT NULL,
    -- The database clock sets it (transaction start, like now()); the app never sends a value.
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT transaction_timestamp(),
    "actor_id" TEXT,
    "actor_username" TEXT NOT NULL,
    "actor_name" TEXT NOT NULL,
    "actor_role" TEXT,
    "action" TEXT NOT NULL,
    "targets" TEXT[],
    "summary" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "reason" TEXT,
    "changes" JSONB NOT NULL DEFAULT '[]',
    "details" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "activity_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activity_log_settings" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "retention_days" INTEGER NOT NULL DEFAULT 60,

    CONSTRAINT "activity_log_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "activity_log_occurred_at_id_idx" ON "activity_log"("occurred_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "activity_log_actor_id_occurred_at_idx" ON "activity_log"("actor_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "activity_log_action_occurred_at_idx" ON "activity_log"("action", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "activity_log_targets_idx" ON "activity_log" USING GIN ("targets");

-- ---------------------------------------------------------------------------------------------
-- Hand-written: rules Prisma does not model.
-- ---------------------------------------------------------------------------------------------

ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_result_check"
  CHECK ("result" IN ('succeeded', 'refused'));
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action_check"
  CHECK (char_length("action") BETWEEN 1 AND 80);

-- A single settings row. Change the retention with:
--   UPDATE "activity_log_settings" SET "retention_days" = 90 WHERE "id" = 1;
ALTER TABLE "activity_log_settings" ADD CONSTRAINT "activity_log_settings_single_row_check"
  CHECK ("id" = 1);
ALTER TABLE "activity_log_settings" ADD CONSTRAINT "activity_log_settings_retention_check"
  CHECK ("retention_days" BETWEEN 1 AND 3650);
INSERT INTO "activity_log_settings" ("id", "retention_days") VALUES (1, 60);

-- Append-only: no one can change an entry, and an entry can be deleted only once it is older than
-- the retention setting (what the cleanup job does). TRUNCATE is refused as well.
-- SET search_path FROM CURRENT pins the schema this migration runs in, so the function reads that
-- schema's settings row (the test schema has its own).
CREATE FUNCTION "activity_log_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
DECLARE
  keep_days integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT "retention_days" INTO keep_days FROM "activity_log_settings" WHERE "id" = 1;
    IF keep_days IS NOT NULL AND OLD."occurred_at" < now() - make_interval(days => keep_days) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Activity log entries are kept for % days and cannot be deleted before then.',
      coalesce(keep_days::text, 'the configured number of')
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RAISE EXCEPTION 'Activity log entries cannot be changed or removed.'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "activity_log_append_only"
  BEFORE UPDATE OR DELETE ON "activity_log"
  FOR EACH ROW EXECUTE FUNCTION "activity_log_guard"();

CREATE TRIGGER "activity_log_no_truncate"
  BEFORE TRUNCATE ON "activity_log"
  FOR EACH STATEMENT EXECUTE FUNCTION "activity_log_guard"();

-- Supabase exposes "public" through its Data API. RLS with no policies denies the anon and
-- authenticated keys; Prisma connects as the table owner, which RLS does not restrict.
ALTER TABLE "activity_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "activity_log_settings" ENABLE ROW LEVEL SECURITY;
