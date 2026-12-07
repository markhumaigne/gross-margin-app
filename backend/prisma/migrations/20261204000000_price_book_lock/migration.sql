-- Lock a price book so nobody can change it while it stays active (issue #12).

-- AlterTable
ALTER TABLE "price_books" ADD COLUMN "locked_at" TIMESTAMPTZ(3),
ADD COLUMN "locked_by" TEXT;

-- ---------------------------------------------------------------------------------------------
-- Hand-written: rules Prisma does not model.
-- ---------------------------------------------------------------------------------------------

-- A lock always records who locked the book and when; unlocking clears both.
ALTER TABLE "price_books" ADD CONSTRAINT "price_books_lock_check"
  CHECK (("locked_at" IS NULL) = ("locked_by" IS NULL));
