import { PublicationInputSchema, type PublicationInput } from '@worldforge/contracts';
import type { ProjectWorkspaceService } from '../project-workspace.js';
import { ImportExportServiceError } from './import-export-model.js';
import { sqliteResult } from '../database/sqlite-result.js';

export async function recordPublication(
  workspace: ProjectWorkspaceService,
  requestId: string,
  raw: PublicationInput,
) {
  const input = PublicationInputSchema.parse(raw);
  const { platform, projectId, versionId, day, state, remove } = input;
  await workspace.writeProject(
    requestId,
    projectId,
    (db) => {
      const chapter = sqliteResult<{ id: string; finalId: string | null } | undefined>(
        db
          .prepare(
            `SELECT c.id,c.final_version_id AS finalId FROM versions v JOIN chapters c ON c.id=v.chapter_id
 JOIN volumes vo ON vo.id=c.volume_id WHERE v.id=? AND vo.project_id=? AND c.deleted_at IS NULL AND vo.deleted_at IS NULL`,
          )
          .get(versionId, projectId),
      );
      if (!chapter || (!remove && chapter.finalId !== versionId))
        throw new ImportExportServiceError(
          'EXPORT_VERSION_REQUIRED',
          'Invalid publication version.',
        );
      const result = remove
        ? db
            .prepare(
              'DELETE FROM publication_records WHERE platform=? AND chapter_id=? AND version_id=? AND state=? AND day=?',
            )
            .run(platform, chapter.id, versionId, state, day)
        : db
            .prepare(
              `INSERT INTO publication_records (platform,chapter_id,version_id,state,day)
VALUES(?,?,?,?,?) ON CONFLICT(platform,chapter_id) DO UPDATE SET state=excluded.state, day=excluded.day
WHERE publication_records.version_id=excluded.version_id AND publication_records.state='scheduled'`,
            )
            .run(platform, chapter.id, versionId, state, day);
      if (!Number(result.changes))
        throw new ImportExportServiceError(
          'EXPORT_VERSION_REQUIRED',
          'Publication record changed.',
        );
      return true;
    },
    { operation: 'textIo.recordPublication', input },
  );
}
