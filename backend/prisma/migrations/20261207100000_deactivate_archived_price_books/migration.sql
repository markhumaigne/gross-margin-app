-- Archiving a price book now deactivates it. Deactivate the books archived before that, so every
-- archived book is inactive and comes back inactive when restored. Data only: no schema change,
-- and no rule is added, so a server still running the earlier code keeps working.
UPDATE "price_books" SET "active" = false WHERE "archived_at" IS NOT NULL AND "active";
