CREATE TABLE memory_key_ledger (
  id             TEXT PRIMARY KEY,
  persona_id     TEXT NOT NULL REFERENCES personas(id),
  domain         TEXT NOT NULL CHECK (domain IN ('subjective')),
  key_pointer    TEXT NOT NULL,
  state          TEXT NOT NULL CHECK (state IN
                   ('staged','abandoned','reclaiming','active','pending_destroy','destroying','destroyed')),
  destruction_origin TEXT CHECK (destruction_origin IN ('content','orphan')),
  owner_kind     TEXT CHECK (owner_kind IN ('node_payload','fragment')),
  owner_id       TEXT,
  reservation_owner      TEXT,
  reservation_expires_at INTEGER,
  claimed_by     TEXT,
  claimed_at     INTEGER,
  claim_generation INTEGER NOT NULL DEFAULT 0 CHECK (claim_generation >= 0),
  attempt_count  INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error_code TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  CHECK ((owner_kind IS NULL) = (owner_id IS NULL)),
  CHECK ((claimed_by IS NULL) = (claimed_at IS NULL)),
  CHECK (
    (state = 'staged'
       AND destruction_origin IS NULL
       AND owner_kind IS NULL AND owner_id IS NULL
       AND reservation_owner IS NOT NULL AND reservation_expires_at IS NOT NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)
    OR (state = 'abandoned'
       AND destruction_origin IS NULL
       AND owner_kind IS NULL AND owner_id IS NULL
       AND reservation_owner IS NOT NULL AND reservation_expires_at IS NOT NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)
    OR (state = 'reclaiming'
       AND destruction_origin = 'orphan'
       AND owner_kind IS NULL AND owner_id IS NULL
       AND reservation_owner IS NOT NULL
       AND reservation_expires_at IS NULL
       AND claimed_by IS NOT NULL AND claimed_at IS NOT NULL)
    OR (state = 'active'
       AND destruction_origin IS NULL
       AND owner_kind IS NOT NULL AND owner_id IS NOT NULL
       AND reservation_owner IS NULL AND reservation_expires_at IS NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)
    OR (state = 'pending_destroy'
       AND destruction_origin = 'content'
       AND owner_kind IS NOT NULL AND owner_id IS NOT NULL
       AND reservation_owner IS NULL AND reservation_expires_at IS NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)
    OR (state = 'destroying'
       AND destruction_origin = 'content'
       AND owner_kind IS NOT NULL AND owner_id IS NOT NULL
       AND reservation_owner IS NULL AND reservation_expires_at IS NULL
       AND claimed_by IS NOT NULL AND claimed_at IS NOT NULL)
    OR (state = 'destroyed' AND destruction_origin = 'content'
       AND owner_kind IS NOT NULL AND owner_id IS NOT NULL
       AND reservation_owner IS NULL AND reservation_expires_at IS NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)
    OR (state = 'destroyed' AND destruction_origin = 'orphan'
       AND owner_kind IS NULL AND owner_id IS NULL
       AND reservation_owner IS NOT NULL
       AND reservation_expires_at IS NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)
  )
);

CREATE UNIQUE INDEX ux_ledger_persona_pointer
  ON memory_key_ledger (persona_id, domain, key_pointer);
CREATE INDEX ix_ledger_state ON memory_key_ledger (state, updated_at);
CREATE INDEX ix_ledger_reservation ON memory_key_ledger (state, reservation_expires_at);

CREATE TABLE memory_forget_aftercare (
  persona_id     TEXT NOT NULL REFERENCES personas(id),
  erase_epoch    INTEGER NOT NULL,
  steps_pending  TEXT NOT NULL
    CHECK (steps_pending IN ('derived','checkpoint','derived,checkpoint')),
  claimed_by     TEXT,
  claimed_at     INTEGER,
  claim_generation INTEGER NOT NULL DEFAULT 0 CHECK (claim_generation >= 0),
  attempts       INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at INTEGER CHECK (next_attempt_at IS NULL OR next_attempt_at >= 0),
  last_error_code TEXT,
  last_failed_at INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (persona_id, erase_epoch),
  CHECK ((claimed_by IS NULL) = (claimed_at IS NULL)),
  CHECK (claimed_by IS NULL OR next_attempt_at IS NULL),
  CHECK (last_error_code IS NULL OR (attempts > 0 AND last_failed_at IS NOT NULL))
);

CREATE UNIQUE INDEX ux_nodes_persona_key
  ON memory_nodes (persona_id, key_id) WHERE key_id IS NOT NULL;
CREATE UNIQUE INDEX ux_fragments_persona_key
  ON memory_fragments (persona_id, key_id) WHERE key_id IS NOT NULL;

INSERT INTO memory_key_ledger (
  id, persona_id, domain, key_pointer, state, destruction_origin,
  owner_kind, owner_id, reservation_owner, reservation_expires_at,
  claimed_by, claimed_at, claim_generation, attempt_count, last_error_code,
  created_at, updated_at
)
SELECT
  lower(hex(randomblob(16))),
  persona_id,
  'subjective',
  key_id,
  'active',
  NULL,
  'node_payload',
  id,
  NULL,
  NULL,
  NULL,
  NULL,
  0,
  0,
  NULL,
  created_at,
  updated_at
FROM memory_nodes
WHERE key_id IS NOT NULL
ORDER BY persona_id ASC, id ASC;

INSERT INTO memory_key_ledger (
  id, persona_id, domain, key_pointer, state, destruction_origin,
  owner_kind, owner_id, reservation_owner, reservation_expires_at,
  claimed_by, claimed_at, claim_generation, attempt_count, last_error_code,
  created_at, updated_at
)
SELECT
  lower(hex(randomblob(16))),
  f.persona_id,
  'subjective',
  f.key_id,
  'active',
  NULL,
  'fragment',
  f.id,
  NULL,
  NULL,
  NULL,
  NULL,
  0,
  0,
  NULL,
  COALESCE(n.created_at, 0),
  COALESCE(n.updated_at, 0)
FROM memory_fragments f
LEFT JOIN memory_nodes n
  ON n.persona_id = f.persona_id AND n.id = f.node_id
WHERE f.key_id IS NOT NULL
ORDER BY f.persona_id ASC, f.id ASC;
