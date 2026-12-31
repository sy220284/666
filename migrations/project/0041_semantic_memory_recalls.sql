-- Derived, author-requested relevance results. Original Final Versions remain authoritative.
CREATE TABLE semantic_memory_recalls (
  run_id TEXT PRIMARY KEY REFERENCES generation_runs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  snapshot_hash TEXT NOT NULL CHECK (length(snapshot_hash) = 64),
  receipt_json TEXT NOT NULL CHECK (json_valid(receipt_json) AND json_type(receipt_json) = 'object'),
  created_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER semantic_memory_requires_owned_run
BEFORE INSERT ON semantic_memory_recalls
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM generation_runs run
    WHERE run.id=NEW.run_id AND run.project_id=NEW.project_id AND run.chapter_id=NEW.chapter_id
      AND run.run_type='validate' AND run.prompt_id='worldforge.memory-recall'
      AND run.status IN ('queued','running')
  ) THEN RAISE(ABORT,'SEMANTIC_MEMORY_RUN_INVALID') END;
END;
