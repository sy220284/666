-- Existing reviews keep their final-version requirement.
ALTER TABLE validation_batches ADD COLUMN review_snapshot INTEGER NOT NULL DEFAULT 0
  CHECK (review_snapshot IN (0, 1));

DROP TRIGGER trg_validation_batch_scope_insert;
CREATE TRIGGER trg_validation_batch_scope_insert
BEFORE INSERT ON validation_batches
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
      FROM versions version
      JOIN chapters chapter ON chapter.id = version.chapter_id
      JOIN volumes volume ON volume.id = chapter.volume_id
     WHERE version.id = NEW.source_version_id
       AND chapter.id = NEW.chapter_id
       AND volume.project_id = NEW.project_id
       AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL
       AND (chapter.final_version_id = version.id OR NEW.review_snapshot = 1)
  ) THEN RAISE(ABORT, 'VALIDATION_BATCH_VERSION_SCOPE_INVALID') END;
  SELECT CASE WHEN NEW.source = 'ai' AND NOT EXISTS (
    SELECT 1
      FROM generation_runs run
     WHERE run.id = NEW.generation_run_id
       AND run.project_id = NEW.project_id
       AND run.chapter_id = NEW.chapter_id
       AND run.run_type = 'validate'
       AND (NEW.review_snapshot = 0 OR EXISTS (
         SELECT 1 FROM generation_input_sources src
          WHERE src.run_id = run.id AND src.source_type = 'version'
            AND src.source_id = NEW.source_version_id
            AND json_extract(src.metadata_json, '$.reviewSnapshot') = 1
       ))
  ) THEN RAISE(ABORT, 'VALIDATION_BATCH_RUN_SCOPE_INVALID') END;
END;

UPDATE projects SET schema_version = 46 WHERE schema_version < 46;
