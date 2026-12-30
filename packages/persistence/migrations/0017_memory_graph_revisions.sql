-- One derived marker per persona, not a history of graph edits. A generation
-- distinguishes persona lifetimes even when an ID and all values are reused.
CREATE TABLE memory_graph_revisions (
  generation INTEGER PRIMARY KEY AUTOINCREMENT,
  persona_id TEXT NOT NULL UNIQUE REFERENCES personas(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision >= 0)
);

INSERT INTO memory_graph_revisions (persona_id)
SELECT id FROM personas ORDER BY id;

CREATE TRIGGER initialize_graph_revision
AFTER INSERT ON personas
BEGIN
  INSERT INTO memory_graph_revisions (persona_id) VALUES (NEW.id);
END;

-- Discard the old local counter on a boundary, including a committed forget.
CREATE TRIGGER renew_graph_revision
AFTER UPDATE OF epoch, state, security_mode ON personas
WHEN OLD.epoch <> NEW.epoch OR OLD.state <> NEW.state OR OLD.security_mode <> NEW.security_mode
BEGIN
  DELETE FROM memory_graph_revisions WHERE persona_id = OLD.id;
  INSERT INTO memory_graph_revisions (persona_id) VALUES (NEW.id);
END;

-- Keep ordinary writes on a single indexed update. The BEFORE triggers
-- cover owner transfers and key collisions, including both keys at once.
-- REPLACE can implicitly delete another owner's row without firing its DELETE
-- trigger. Invalidate the existing owner before it disappears. These triggers
-- write only the separate marker table, never the subject row. NEW.id covers
-- logical IDs; check rowid too for an explicitly supplied physical key.
CREATE TRIGGER invalidate_graph_on_node_insert
AFTER INSERT ON memory_nodes
BEGIN
  UPDATE memory_graph_revisions SET revision = revision + 1 WHERE persona_id = NEW.persona_id;
END;

CREATE TRIGGER invalidate_graph_on_node_replace
BEFORE INSERT ON memory_nodes
WHEN EXISTS (
  SELECT 1 FROM memory_nodes
  WHERE (id = NEW.id OR rowid = NEW.rowid) AND persona_id <> NEW.persona_id
)
BEGIN
  UPDATE memory_graph_revisions SET revision = revision + 1
  WHERE persona_id IN (SELECT persona_id FROM memory_nodes WHERE id = NEW.id OR rowid = NEW.rowid);
END;

CREATE TRIGGER invalidate_graph_on_node_update
AFTER UPDATE ON memory_nodes
BEGIN
  UPDATE memory_graph_revisions SET revision = revision + 1 WHERE persona_id = NEW.persona_id;
END;

CREATE TRIGGER invalidate_graph_on_node_move
BEFORE UPDATE ON memory_nodes
WHEN OLD.persona_id <> NEW.persona_id OR OLD.id IS NOT NEW.id OR OLD.rowid <> NEW.rowid
BEGIN
  UPDATE memory_graph_revisions SET revision = revision + 1
  WHERE persona_id IN (
    SELECT OLD.persona_id
    UNION ALL
    SELECT persona_id FROM memory_nodes WHERE id = NEW.id OR rowid = NEW.rowid
  );
END;

CREATE TRIGGER invalidate_graph_on_node_delete
AFTER DELETE ON memory_nodes
BEGIN
  UPDATE memory_graph_revisions SET revision = revision + 1 WHERE persona_id = OLD.persona_id;
END;

CREATE TRIGGER invalidate_graph_on_edge_insert
AFTER INSERT ON memory_edges
BEGIN
  UPDATE memory_graph_revisions SET revision = revision + 1 WHERE persona_id = NEW.persona_id;
END;

CREATE TRIGGER invalidate_graph_on_edge_replace
BEFORE INSERT ON memory_edges
WHEN EXISTS (
  SELECT 1 FROM memory_edges
  WHERE (id = NEW.id OR rowid = NEW.rowid) AND persona_id <> NEW.persona_id
)
BEGIN
  UPDATE memory_graph_revisions SET revision = revision + 1
  WHERE persona_id IN (SELECT persona_id FROM memory_edges WHERE id = NEW.id OR rowid = NEW.rowid);
END;

CREATE TRIGGER invalidate_graph_on_edge_update
AFTER UPDATE ON memory_edges
BEGIN
  UPDATE memory_graph_revisions SET revision = revision + 1 WHERE persona_id = NEW.persona_id;
END;

CREATE TRIGGER invalidate_graph_on_edge_move
BEFORE UPDATE ON memory_edges
WHEN OLD.persona_id <> NEW.persona_id OR OLD.id IS NOT NEW.id OR OLD.rowid <> NEW.rowid
BEGIN
  UPDATE memory_graph_revisions SET revision = revision + 1
  WHERE persona_id IN (
    SELECT OLD.persona_id
    UNION ALL
    SELECT persona_id FROM memory_edges WHERE id = NEW.id OR rowid = NEW.rowid
  );
END;

CREATE TRIGGER invalidate_graph_on_edge_delete
AFTER DELETE ON memory_edges
BEGIN
  UPDATE memory_graph_revisions SET revision = revision + 1 WHERE persona_id = OLD.persona_id;
END;
