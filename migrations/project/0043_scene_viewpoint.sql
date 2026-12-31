-- migration-policy: allow-unscoped-write
-- NULL means unassigned. Legacy scenes never infer a narrator from cast order.
ALTER TABLE scene_beats ADD COLUMN viewpoint TEXT;
CREATE INDEX idx_scene_viewpoint ON scene_beats(project_id, viewpoint, chapter_id) WHERE deleted_at IS NULL;

CREATE TRIGGER scene_viewpoint_insert BEFORE INSERT ON scene_beats
WHEN NEW.viewpoint IS NOT NULL AND NEW.viewpoint NOT IN ('omniscient','observer')
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM json_each(NEW.character_ids_json) member
    JOIN entities e ON e.id=member.value AND e.project_id=NEW.project_id
    WHERE e.id=NEW.viewpoint AND e.entity_type='character' AND e.status='active'
  ) THEN RAISE(ABORT,'SCENE_VIEWPOINT_INVALID') END;
END;

CREATE TRIGGER scene_viewpoint_update BEFORE UPDATE OF viewpoint ON scene_beats
WHEN NEW.viewpoint IS NOT NULL AND NEW.viewpoint NOT IN ('omniscient','observer')
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM json_each(NEW.character_ids_json) member
    JOIN entities e ON e.id=member.value AND e.project_id=NEW.project_id
    WHERE e.id=NEW.viewpoint AND e.entity_type='character' AND e.status='active'
  ) THEN RAISE(ABORT,'SCENE_VIEWPOINT_INVALID') END;
END;

UPDATE projects SET schema_version = 43;
