-- 0012_erasure_tombstones.sql — SH-013 E7 irreversible erasure tombstones
-- No foreign keys: tombstones must outlive deleted memory rows but never store
-- original content. PK makes repeated erasure idempotent per persona/node.

CREATE TABLE erasure_tombstones (
  persona_id   TEXT NOT NULL,
  node_id      TEXT NOT NULL,
  erase_epoch  INTEGER NOT NULL,
  erased_at    INTEGER NOT NULL,
  reason_code  TEXT,
  PRIMARY KEY (persona_id, node_id)
);
