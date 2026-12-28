-- Store only the end of the last committed observation window per persona.
-- No recall history is synthesized when upgrading an existing store.

CREATE TABLE memory_consolidation_watermarks (
  persona_id TEXT NOT NULL PRIMARY KEY REFERENCES personas(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL CHECK (typeof(epoch) = 'integer' AND epoch BETWEEN 0 AND 9007199254740991),
  through_ms INTEGER NOT NULL CHECK (typeof(through_ms) = 'integer' AND through_ms BETWEEN 1 AND 9007199254740991)
);
