-- 0007_personas_security_mode.sql — P3 persona security mode (DATA-MODEL §4.3)
--
-- Additive and non-destructive: existing rows take the default mode (1).
-- Rollback is forward-only; see README migration rollback notes.

ALTER TABLE personas
  ADD COLUMN security_mode TEXT NOT NULL DEFAULT 'subjective_forgetting'
  CHECK (security_mode IN ('subjective_forgetting','complete_record'));
