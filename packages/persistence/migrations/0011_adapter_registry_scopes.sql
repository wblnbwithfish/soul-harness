-- SH-013 E4 / DP6: persist capability scopes on adapter_registry rows as
-- DATA-MODEL §3.6 `scopes_json`. Existing rows default to an empty array so
-- stimulus-only adapters keep their previous behaviour; repositories validate
-- the vocabulary against contracts CAPABILITY_SCOPES.

ALTER TABLE adapter_registry
  ADD COLUMN scopes_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(scopes_json) AND json_type(scopes_json) = 'array');
