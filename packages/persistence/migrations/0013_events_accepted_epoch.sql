-- 0013_events_accepted_epoch.sql — SH-013 E7.R1-A Event forgetting-generation binding
--
-- Accepted events record the persona epoch observed when the accept transaction
-- committed. Legacy rows stay NULL and fail closed at the encode boundary; they
-- are never backfilled with the current epoch.

ALTER TABLE events ADD COLUMN accepted_epoch INTEGER;
