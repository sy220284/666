CREATE TABLE publication_records (
  platform TEXT NOT NULL CHECK(length(platform) BETWEEN 1 AND 60),
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK(length(day) = 10),
  state TEXT NOT NULL CHECK(state IN ('scheduled','published')),
  PRIMARY KEY (platform,chapter_id)
) STRICT;

UPDATE projects SET schema_version = 47 WHERE schema_version < 47;
