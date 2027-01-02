CREATE TABLE creative_studies (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('book','report','snapshot','method','watch','trace','benchmark')),
  commercial INTEGER NOT NULL CHECK (commercial IN (0,1)),
  title TEXT NOT NULL,
  revision TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload))
) STRICT;

CREATE INDEX creative_studies_catalog ON creative_studies(project_id,kind,updated_at);
CREATE INDEX creative_studies_reports ON creative_studies(
  project_id, json_extract(payload,'$.origin.id'), json_extract(payload,'$.ordinal')
) WHERE kind='report';

CREATE TABLE study_chapters (
  book_id TEXT NOT NULL REFERENCES creative_studies(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal > 0),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY(book_id,ordinal)
) STRICT;
UPDATE projects SET schema_version = 48 WHERE schema_version < 48;
