-- Archive a price book (soft delete) and restore it later (issue #14).

-- AlterTable
ALTER TABLE "price_books" ADD COLUMN "archived_at" TIMESTAMPTZ(3),
ADD COLUMN "archived_by" TEXT;

-- ---------------------------------------------------------------------------------------------
-- Hand-written: rules Prisma does not model.
-- ---------------------------------------------------------------------------------------------

-- An archive always records who archived the book and when; restoring clears both.
ALTER TABLE "price_books" ADD CONSTRAINT "price_books_archive_check"
  CHECK (("archived_at" IS NULL) = ("archived_by" IS NULL));

-- A locked book can't be archived, and an archived book can't be locked.
ALTER TABLE "price_books" ADD CONSTRAINT "price_books_archive_lock_check"
  CHECK ("archived_at" IS NULL OR "locked_at" IS NULL);

-- An archived book frees up its name: names stay unique, ignoring case, among the others only.
DROP INDEX "price_books_name_lower_key";
CREATE UNIQUE INDEX "price_books_name_lower_key" ON "price_books" (lower("name"))
  WHERE "archived_at" IS NULL;
