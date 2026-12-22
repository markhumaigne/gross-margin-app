-- The API's own database role (issue #37). The role that applies the migrations owns every table,
-- so neither grants nor row level security restrict it. The API gets a role of its own that can do
-- what the API does and nothing else. backend/src/database/access-model.ts lists the same access,
-- and "npm run db:access -w backend" compares a database with it.
--
-- Nothing changes for a running API: it keeps the login it has until DATABASE_URL is changed.

-- Roles belong to the whole server, not to one schema, so the role may already be there (the test
-- schema gets the same migrations). It can't sign in yet: the database owner sets its password and
-- LOGIN (README, "Database roles"), so no password is ever in a migration.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gross_margin_api') THEN
    CREATE ROLE "gross_margin_api" NOLOGIN;
  END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO "gross_margin_api"', current_schema());
END $$;

-- Accounts are never deleted: a resigned account stays for its name and history.
GRANT SELECT, INSERT, UPDATE ON "users" TO "gross_margin_api";
GRANT SELECT, INSERT, DELETE ON "price_type_grants" TO "gross_margin_api";
GRANT SELECT, INSERT, DELETE ON "price_book_grants" TO "gross_margin_api";
GRANT SELECT, INSERT, UPDATE, DELETE ON "price_books" TO "gross_margin_api";
-- Saving a price book replaces its rows.
GRANT SELECT, INSERT, DELETE ON "price_book_entries" TO "gross_margin_api";
-- DELETE is for the retention clean-up; the append-only trigger refuses any newer entry.
GRANT SELECT, INSERT, DELETE ON "activity_log" TO "gross_margin_api";
GRANT USAGE ON SEQUENCE "activity_log_id_seq" TO "gross_margin_api";
-- The retention setting is changed by the database owner, not by the API.
GRANT SELECT ON "activity_log_settings" TO "gross_margin_api";

-- Row level security stays on for every table. These policies let in the API's role only; the
-- grants above decide what it may do. Who may see which price book is checked in the API.
CREATE POLICY "api_access" ON "users" FOR ALL TO "gross_margin_api" USING (true) WITH CHECK (true);
CREATE POLICY "api_access" ON "price_type_grants" FOR ALL TO "gross_margin_api" USING (true) WITH CHECK (true);
CREATE POLICY "api_access" ON "price_book_grants" FOR ALL TO "gross_margin_api" USING (true) WITH CHECK (true);
CREATE POLICY "api_access" ON "price_books" FOR ALL TO "gross_margin_api" USING (true) WITH CHECK (true);
CREATE POLICY "api_access" ON "price_book_entries" FOR ALL TO "gross_margin_api" USING (true) WITH CHECK (true);
CREATE POLICY "api_access" ON "activity_log" FOR ALL TO "gross_margin_api" USING (true) WITH CHECK (true);
CREATE POLICY "api_access" ON "activity_log_settings" FOR ALL TO "gross_margin_api" USING (true) WITH CHECK (true);

-- The app never uses Supabase's Data API, so its roles need no access to these tables. Supabase
-- grants them everything by default, on new tables too; row level security stops anon and
-- authenticated, but not service_role. Other Postgres servers don't have these roles.
DO $$
DECLARE
  data_api_role text;
BEGIN
  FOR data_api_role IN
    SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
  LOOP
    EXECUTE format('REVOKE ALL ON "users", "price_type_grants", "price_book_grants", "price_books", '
      '"price_book_entries", "activity_log", "activity_log_settings", "_prisma_migrations" FROM %I',
      data_api_role);
    EXECUTE format('REVOKE ALL ON SEQUENCE "activity_log_id_seq" FROM %I', data_api_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON TABLES FROM %I',
      current_schema(), data_api_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON SEQUENCES FROM %I',
      current_schema(), data_api_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON FUNCTIONS FROM %I',
      current_schema(), data_api_role);
  END LOOP;
END $$;
