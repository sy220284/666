-- migration-policy: allow-unscoped-write
-- Repair the metadata left at 40 by 0041 without changing its recorded checksum.
UPDATE projects SET schema_version = 42;
