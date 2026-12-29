-- The visitor's IP address on price book entries (issue #60). It is part of the entry, so it can't be
-- changed and is deleted with it after the retention period. Entries from before have none.
--
-- An attempt at a price book outside someone's access is stored as that person may see it ("Price
-- book not found."), and its true reason in a column of its own. A release from before this one
-- shows entries as they are stored and doesn't read the column, so going back to one tells nobody
-- that such a price book exists.
--
-- The API's role reads and adds whole rows, so it needs no new access.

-- AlterTable
ALTER TABLE "activity_log" ADD COLUMN "hidden_reason" TEXT,
ADD COLUMN "ip_address" TEXT;
