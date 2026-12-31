-- migration-policy: allow-unscoped-write
-- New trial receipts only. Existing model-support aggregates cannot reconstruct past samples.
CREATE TABLE model_evaluation_runs (
  evaluation_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  identity_hash TEXT NOT NULL,
  report_json TEXT NOT NULL CHECK(json_valid(report_json)),
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_model_evaluation_project_time ON model_evaluation_runs(project_id, started_at DESC);
UPDATE projects SET schema_version = 44;
