-- The visitor's IP address on price book entries (issue #60). It is part of the entry, so it can't be
-- changed and is deleted with it after the retention period. Entries from before have none.
-- The API's role reads and adds whole rows, so it needs no new access.

-- AlterTable
ALTER TABLE "activity_log" ADD COLUMN "ip_address" TEXT;
