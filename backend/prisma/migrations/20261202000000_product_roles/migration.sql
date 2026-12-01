-- Product Head, Product Manager and Product Assistant (issue #3).

-- Runs first, before anything changes: only one Product Team account can become the Product Head.
-- With several, an Admin chooses (README, "Moving Product Team accounts") and deploys again.
DO $$
DECLARE
  team_count integer;
  team_names text;
BEGIN
  SELECT count(*), string_agg("username", ', ' ORDER BY "username")
    INTO team_count, team_names
    FROM "users" WHERE "role" = 'product-team';
  IF team_count > 1 THEN
    RAISE EXCEPTION 'Found % Product Team accounts (%). Only one can become the Product Head: see "Moving Product Team accounts" in README.md.',
      team_count, team_names;
  END IF;
  IF team_count = 1 AND EXISTS (SELECT 1 FROM "users" WHERE "role" = 'product-head') THEN
    RAISE EXCEPTION 'A Product Head already exists, so Product Team account % cannot become one: see "Moving Product Team accounts" in README.md.',
      team_names;
  END IF;
END $$;

-- AlterTable
ALTER TABLE "users" ADD COLUMN "resigned_at" TIMESTAMPTZ(3),
ADD COLUMN "password_changed_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "price_type_grants" (
    "user_id" TEXT NOT NULL,
    "price_type" TEXT NOT NULL,

    CONSTRAINT "price_type_grants_pkey" PRIMARY KEY ("user_id","price_type")
);

-- CreateTable
CREATE TABLE "price_book_grants" (
    "user_id" TEXT NOT NULL,
    "price_book_id" TEXT NOT NULL,

    CONSTRAINT "price_book_grants_pkey" PRIMARY KEY ("user_id","price_book_id")
);

-- CreateIndex
CREATE INDEX "price_book_grants_price_book_id_idx" ON "price_book_grants"("price_book_id");

-- AddForeignKey
ALTER TABLE "price_type_grants" ADD CONSTRAINT "price_type_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_book_grants" ADD CONSTRAINT "price_book_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_book_grants" ADD CONSTRAINT "price_book_grants_price_book_id_fkey" FOREIGN KEY ("price_book_id") REFERENCES "price_books"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Hand-written: rules Prisma does not model.
-- ---------------------------------------------------------------------------------------------

ALTER TABLE "price_type_grants" ADD CONSTRAINT "price_type_grants_price_type_check"
  CHECK ("price_type" IN ('PL', 'PS', 'PI'));
-- A resigned account is closed for good: it can never be active again.
ALTER TABLE "users" ADD CONSTRAINT "users_resigned_check"
  CHECK ("resigned_at" IS NULL OR "active" = false);

-- Product Team becomes Product Head (at most one account, checked above).
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_role_check";
UPDATE "users" SET "role" = 'product-head' WHERE "role" = 'product-team';
ALTER TABLE "users" ADD CONSTRAINT "users_role_check"
  CHECK ("role" IN ('admin', 'accounting-head', 'product-head', 'product-manager',
    'product-assistant'));
CREATE UNIQUE INDEX "users_one_product_head_key" ON "users" ("role")
  WHERE "role" = 'product-head';

-- Supabase exposes "public" through its Data API. RLS with no policies denies the anon and
-- authenticated keys; Prisma connects as the table owner, which RLS does not restrict.
ALTER TABLE "price_type_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "price_book_grants" ENABLE ROW LEVEL SECURITY;
