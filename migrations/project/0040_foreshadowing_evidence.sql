-- migration-policy: allow-unscoped-write
-- Legacy links remain chapter-only. Prose stays in immutable version_blocks.
ALTER TABLE foreshadowing_chapters ADD COLUMN evidence_version_id TEXT;
ALTER TABLE foreshadowing_chapters ADD COLUMN evidence_block_id TEXT;
ALTER TABLE foreshadowing_chapters ADD COLUMN evidence_hash TEXT CHECK (
  (evidence_version_id IS NULL AND evidence_block_id IS NULL AND evidence_hash IS NULL)
  OR (evidence_version_id IS NOT NULL AND evidence_block_id IS NOT NULL
      AND evidence_hash IS NOT NULL AND length(evidence_hash) = 64)
);
UPDATE projects SET schema_version = 40;
