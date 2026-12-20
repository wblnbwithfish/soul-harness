-- 0009_factual_records.sql — P3 complete factual records + gate audit (DATA-MODEL §4.3)
--
-- Mode (1/2) lives on personas.security_mode; records do not duplicate it.
-- No byte_len column. source_event_id is nullable and has no global unique index.
-- enc_key_id is a pointer only; key material never enters the database.

CREATE TABLE factual_records (
  id                TEXT PRIMARY KEY,
  persona_id        TEXT NOT NULL REFERENCES personas(id),
  content_enc       BLOB NOT NULL,
  enc_key_id        TEXT NOT NULL,
  source_event_id   TEXT,
  ciphertext_sha256 TEXT NOT NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX ix_factual_records_persona ON factual_records (persona_id, created_at);

-- Metadata-only gate audit. No content, hash, key or ciphertext columns.
-- record_id is intentionally not a FK: denied attempts may reference a missing
-- record, and audit rows may outlive deleted records until E4 retention prunes.
CREATE TABLE factual_gate_audits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  persona_id  TEXT NOT NULL REFERENCES personas(id),
  record_id   TEXT NOT NULL CHECK (length(record_id) BETWEEN 1 AND 128),
  at          INTEGER NOT NULL,
  caller      TEXT NOT NULL CHECK (length(caller) BETWEEN 1 AND 128),
  result_code TEXT NOT NULL CHECK (result_code IN ('granted','denied'))
);
CREATE INDEX ix_factual_gate_audits_persona ON factual_gate_audits (persona_id, at);
CREATE INDEX ix_factual_gate_audits_at ON factual_gate_audits (at);
