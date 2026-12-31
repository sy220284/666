-- migration-policy: allow-unscoped-write
-- Expand the derived retry queue to research targets without losing pending/failed work.
-- Recreate the frozen 0020 triggers verbatim around the queue table replacement.
DROP TRIGGER trg_search_queue_draft_after_insert;
DROP TRIGGER trg_search_queue_draft_after_update;
DROP TRIGGER trg_search_queue_draft_after_delete;
DROP TRIGGER trg_search_queue_draft_block_after_insert;
DROP TRIGGER trg_search_queue_draft_block_after_update;
DROP TRIGGER trg_search_queue_draft_block_after_delete;
DROP TRIGGER trg_search_queue_version_after_insert;
DROP TRIGGER trg_search_queue_version_block_after_insert;
DROP TRIGGER trg_search_queue_entity_after_insert;
DROP TRIGGER trg_search_queue_entity_after_update;
DROP TRIGGER trg_search_queue_entity_after_delete;
DROP TRIGGER trg_search_queue_canon_fact_after_insert;
DROP TRIGGER trg_search_queue_canon_fact_after_update;
DROP TRIGGER trg_search_queue_canon_fact_after_delete;
DROP TRIGGER trg_search_queue_chapter_projection_after_update;
DROP TRIGGER trg_search_queue_volume_projection_after_update;

DROP INDEX idx_search_index_queue_status;
ALTER TABLE search_index_queue RENAME TO search_index_queue_v44;

CREATE TABLE search_index_queue (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('draft', 'version', 'entity', 'research')),
  target_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('upsert', 'delete')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(target_type, target_id)
) STRICT;

CREATE INDEX idx_search_index_queue_status
ON search_index_queue(status, created_at, id);

INSERT INTO search_index_queue(
  id, target_type, target_id, operation, status, attempt_count,
  last_error_code, created_at, updated_at
)
SELECT id, target_type, target_id, operation, status, attempt_count,
       last_error_code, created_at, updated_at FROM search_index_queue_v44;

DROP TABLE search_index_queue_v44;

CREATE TRIGGER trg_search_queue_draft_after_insert
AFTER INSERT ON drafts
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('draft-' || NEW.id, 'draft', NEW.id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_draft_after_update
AFTER UPDATE OF status, chapter_id ON drafts
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('draft-' || NEW.id, 'draft', NEW.id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_draft_after_delete
AFTER DELETE ON drafts
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('draft-' || OLD.id, 'draft', OLD.id, 'delete', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'delete', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_draft_block_after_insert
AFTER INSERT ON draft_blocks
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('draft-' || NEW.draft_id, 'draft', NEW.draft_id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_draft_block_after_update
AFTER UPDATE OF draft_id, logical_block_id, order_key, block_type, text, attributes_json, source, locked, content_hash, revision ON draft_blocks
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('draft-' || OLD.draft_id, 'draft', OLD.draft_id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('draft-' || NEW.draft_id, 'draft', NEW.draft_id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_draft_block_after_delete
AFTER DELETE ON draft_blocks
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('draft-' || OLD.draft_id, 'draft', OLD.draft_id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_version_after_insert
AFTER INSERT ON versions
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('version-' || NEW.id, 'version', NEW.id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_version_block_after_insert
AFTER INSERT ON version_blocks
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('version-' || NEW.version_id, 'version', NEW.version_id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_entity_after_insert
AFTER INSERT ON entities
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('entity-' || NEW.id, 'entity', NEW.id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_entity_after_update
AFTER UPDATE OF entity_type, name, aliases_json, summary, status, archived_at ON entities
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('entity-' || NEW.id, 'entity', NEW.id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_entity_after_delete
AFTER DELETE ON entities
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('entity-' || OLD.id, 'entity', OLD.id, 'delete', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'delete', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_canon_fact_after_insert
AFTER INSERT ON canon_facts
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('entity-' || NEW.entity_id, 'entity', NEW.entity_id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_canon_fact_after_update
AFTER UPDATE OF entity_id, fact_key, value_json, description, status ON canon_facts
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('entity-' || OLD.entity_id, 'entity', OLD.entity_id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('entity-' || NEW.entity_id, 'entity', NEW.entity_id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_canon_fact_after_delete
AFTER DELETE ON canon_facts
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  VALUES('entity-' || OLD.entity_id, 'entity', OLD.entity_id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_chapter_projection_after_update
AFTER UPDATE OF title, volume_id, deleted_at ON chapters
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  SELECT 'draft-' || id, 'draft', id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM drafts WHERE chapter_id = NEW.id
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  SELECT 'version-' || id, 'version', id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM versions WHERE chapter_id = NEW.id
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

CREATE TRIGGER trg_search_queue_volume_projection_after_update
AFTER UPDATE OF deleted_at ON volumes
BEGIN
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  SELECT 'draft-' || draft.id, 'draft', draft.id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM drafts draft JOIN chapters chapter ON chapter.id = draft.chapter_id
   WHERE chapter.volume_id = NEW.id
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  INSERT INTO search_index_queue(id, target_type, target_id, operation, status, attempt_count, last_error_code, created_at, updated_at)
  SELECT 'version-' || version.id, 'version', version.id, 'upsert', 'pending', 0, NULL,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM versions version JOIN chapters chapter ON chapter.id = version.chapter_id
   WHERE chapter.volume_id = NEW.id
  ON CONFLICT(target_type, target_id) DO UPDATE SET
    operation = 'upsert', status = 'pending', attempt_count = 0, last_error_code = NULL,
    updated_at = excluded.updated_at;
  UPDATE search_index_state SET status = 'stale',
    stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_error_code = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE singleton_id = 1;
END;

-- Legacy clone or initial index records may have no queue after all derived rows
-- were removed. A previous research rebuild failure was not representable at all.
INSERT INTO search_index_queue(
  id, target_type, target_id, operation, status, attempt_count,
  last_error_code, created_at, updated_at
)
SELECT 'migration-45-draft-' || id, 'draft', id, 'upsert', 'pending', 0,
       NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM drafts
 WHERE EXISTS (SELECT 1 FROM search_index_state WHERE singleton_id = 1 AND last_indexed_at IS NULL)
ON CONFLICT(target_type, target_id) DO NOTHING;

INSERT INTO search_index_queue(
  id, target_type, target_id, operation, status, attempt_count,
  last_error_code, created_at, updated_at
)
SELECT 'migration-45-version-' || id, 'version', id, 'upsert', 'pending', 0,
       NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM versions
 WHERE EXISTS (SELECT 1 FROM search_index_state WHERE singleton_id = 1 AND last_indexed_at IS NULL)
ON CONFLICT(target_type, target_id) DO NOTHING;

INSERT INTO search_index_queue(
  id, target_type, target_id, operation, status, attempt_count,
  last_error_code, created_at, updated_at
)
SELECT 'migration-45-entity-' || id, 'entity', id, 'upsert', 'pending', 0,
       NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM entities
 WHERE EXISTS (SELECT 1 FROM search_index_state WHERE singleton_id = 1 AND last_indexed_at IS NULL)
ON CONFLICT(target_type, target_id) DO NOTHING;

INSERT INTO search_index_queue(
  id, target_type, target_id, operation, status, attempt_count,
  last_error_code, created_at, updated_at
)
SELECT 'migration-45-research-' || id, 'research', id, 'upsert', 'pending', 0,
       NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM research_notes
 WHERE 1 = 1
ON CONFLICT(target_type, target_id) DO NOTHING;


UPDATE search_index_state
   SET status = 'stale',
       stale_at = COALESCE(stale_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE singleton_id = 1 AND EXISTS (SELECT 1 FROM search_index_queue);

UPDATE projects SET schema_version = 45;
