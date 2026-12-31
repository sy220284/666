import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, it } from 'vitest';

import { ProjectDatabase, loadMigrations } from '../../packages/core-service/src/database/index.js';

it('migrates the v44 index retry queue without discarding errors or legacy unindexed research', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'worldforge-index-retry-migration-'));
  const timestamp = '2026-12-31T00:00:00.000Z';
  const databasePath = path.join(root, 'project.sqlite');
  const migrations = await loadMigrations('migrations/project', 'project');
  const projectId = randomUUID();
  const noteId = randomUUID();
  const failedId = randomUUID();
  try {
    const old = await ProjectDatabase.open({
      path: databasePath,
      migrations: migrations.slice(0, 44),
      appVersion: '0.1.0',
    });
    try {
      await old.write(randomUUID(), (connection) => {
        connection
          .prepare(
            "INSERT INTO projects(id,name,channel,schema_version,created_at,updated_at) VALUES(?,'旧项目','test',44,?,?)",
          )
          .run(projectId, timestamp, timestamp);
        connection
          .prepare(
            "INSERT INTO research_notes(id,project_id,title,body,created_at,updated_at) VALUES(?,?,'研究资料','旧版重建失败的原文',?,?)",
          )
          .run(noteId, projectId, timestamp, timestamp);
        connection
          .prepare(
            `INSERT INTO search_index_queue(id,target_type,target_id,operation,status,attempt_count,
            last_error_code,created_at,updated_at) VALUES('failed','entity',?,'upsert','failed',3,'OLD_ERROR',?,?)`,
          )
          .run(failedId, timestamp, timestamp);
      });
    } finally {
      await old.close();
    }
    const migrated = await ProjectDatabase.open({
      path: databasePath,
      migrations,
      appVersion: '0.1.0',
      prepareRecoveryPoint: async () => undefined,
    });
    try {
      expect(migrated.schemaVersion).toBeGreaterThanOrEqual(45);
      const rows = migrated.read((connection) =>
        connection
          .prepare(
            'SELECT target_type AS type, target_id AS targetId, status, attempt_count AS attempts, last_error_code AS error FROM search_index_queue ORDER BY type',
          )
          .all(),
      );
      expect(rows).toEqual([
        { type: 'entity', targetId: failedId, status: 'failed', attempts: 3n, error: 'OLD_ERROR' },
        { type: 'research', targetId: noteId, status: 'pending', attempts: 0n, error: null },
      ]);
      expect(
        migrated.read((connection) =>
          connection.prepare('SELECT body FROM research_notes WHERE id = ?').get(noteId),
        ),
      ).toEqual({ body: '旧版重建失败的原文' });
      expect(
        migrated.read((connection) =>
          connection
            .prepare(
              "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_search_queue_%'",
            )
            .get(),
        ),
      ).toEqual({ count: 16n });
      expect(migrated.foreignKeyCheck()).toEqual([]);
    } finally {
      await migrated.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
