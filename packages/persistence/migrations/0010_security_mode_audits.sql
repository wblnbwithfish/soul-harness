-- SH-013 E4: persona security_mode switch audit (metadata only).
--
-- Only metadata is recorded: who switched which persona between which modes,
-- when, and which data disposition was requested. No content, hash, key or
-- ciphertext is ever stored here. Rows are append-only; E4 does not prune.

CREATE TABLE persona_security_mode_audits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  persona_id  TEXT NOT NULL REFERENCES personas(id),
  from_mode   TEXT NOT NULL CHECK (from_mode IN ('subjective_forgetting','complete_record')),
  to_mode     TEXT NOT NULL CHECK (to_mode IN ('subjective_forgetting','complete_record')),
  at          INTEGER NOT NULL,
  actor       TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  disposition TEXT NOT NULL CHECK (disposition IN ('delete_factual_records','retain_ciphertext_without_key','new_records_only')),
  CHECK (from_mode <> to_mode),
  CHECK (
    (from_mode = 'complete_record' AND to_mode = 'subjective_forgetting'
      AND disposition IN ('delete_factual_records','retain_ciphertext_without_key'))
    OR
    (from_mode = 'subjective_forgetting' AND to_mode = 'complete_record'
      AND disposition = 'new_records_only')
  )
);

CREATE INDEX ix_persona_security_mode_audits_persona
  ON persona_security_mode_audits (persona_id, at);

CREATE INDEX ix_persona_security_mode_audits_at
  ON persona_security_mode_audits (at);
