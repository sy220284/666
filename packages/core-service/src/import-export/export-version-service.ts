import { recordPublication } from './publication-records.js';
import { randomUUID } from 'node:crypto';
import { readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import {
  ExportVersionCatalogSchema,
  ExportVersionsInputSchema,
  ExportVersionsResultSchema,
  type PublicationInput,
  type ExportVersionCatalog,
  type ExportVersionsInput,
  type ExportVersionsResult,
} from '@worldforge/contracts';

import { parseDocx } from '../docx-transfer.js';
import { publishFileNoReplace } from '../file-publish.js';
import type { ProjectWorkspaceService } from '../project-workspace.js';
import {
  durableWrite,
  existingWritableDirectory,
  safeFileName,
  syncDirectory,
} from './export-file-policy.js';
import { renderExportContent } from './export-renderer.js';
import {
  ImportExportServiceError,
  sha256,
  type ExportBlockRow,
  type ExportVersionRow,
  type ImportExportServiceOptions,
} from './import-export-model.js';
import { sqliteResult } from '../database/sqlite-result.js';

export class ExportVersionService {
  readonly #workspace: ProjectWorkspaceService;
  readonly #idFactory: () => string;
  readonly #writeTarget: (filePath: string, content: Buffer) => Promise<void>;
  readonly #faultInjector: ImportExportServiceOptions['faultInjector'];

  constructor(workspace: ProjectWorkspaceService, options: ImportExportServiceOptions = {}) {
    this.#workspace = workspace;
    this.#idFactory = options.idFactory ?? randomUUID;
    this.#writeTarget = options.writeTarget ?? durableWrite;
    this.#faultInjector = options.faultInjector;
  }

  async recordPublication(requestId: string, input: PublicationInput) {
    await recordPublication(this.#workspace, requestId, input);
    return this.listExportVersions(input.projectId);
  }
  listExportVersions(projectId: string): ExportVersionCatalog {
    this.#workspace.assertActiveProject(projectId);
    return this.#workspace.readProject(projectId, (database) => {
      const rows = sqliteResult<ExportVersionRow[]>(
        database
          .prepare(
            `SELECT v.id AS versionId, vo.id AS volumeId, vo.title AS volumeTitle,
                  c.id AS chapterId, c.title AS chapterTitle, v.title AS versionTitle,
                  v.word_count AS wordCount, v.created_at AS createdAt,
                  CASE WHEN c.final_version_id = v.id THEN 1 ELSE 0 END AS finalized,
                  vo.order_key AS volumeOrder, c.order_key AS chapterOrder
             FROM versions v
             JOIN chapters c ON c.id = v.chapter_id
             JOIN volumes vo ON vo.id = c.volume_id
            WHERE vo.project_id = ? AND vo.deleted_at IS NULL AND c.deleted_at IS NULL
            ORDER BY vo.order_key, c.order_key, v.created_at DESC, v.id DESC`,
          )
          .all(projectId),
      );
      // Include chapters without a single saved version. Never send draft text to the picker.
      const chapters = database
        .prepare(
          `SELECT c.id AS chapterId, vo.title AS volumeTitle, c.title AS chapterTitle,
                  CASE
                    WHEN f.id IS NOT NULL THEN
                      CASE WHEN f.source_draft_id = d.id AND f.source_revision = d.revision
                           THEN 'final' ELSE 'revised' END
                    WHEN EXISTS (
                      SELECT 1 FROM draft_blocks b WHERE b.draft_id = d.id
                        AND trim(b.text, char(9, 10, 13, 32, 12288)) <> ''
                    ) THEN 'draft'
                    ELSE 'empty'
                  END AS state
             FROM volumes vo
             JOIN chapters c ON c.volume_id = vo.id
             LEFT JOIN drafts d ON d.id = c.active_draft_id AND d.chapter_id = c.id
             LEFT JOIN versions f ON f.id = c.final_version_id AND f.chapter_id = c.id
            WHERE vo.project_id = ? AND vo.deleted_at IS NULL AND c.deleted_at IS NULL
            ORDER BY vo.order_key, c.order_key`,
        )
        .all(projectId);
      return ExportVersionCatalogSchema.parse({
        projectId,
        chapters,
        publications: database
          .prepare(
            `SELECT r.platform,r.chapter_id AS chapterId,r.version_id AS versionId,r.state,r.day
FROM publication_records r JOIN chapters c ON c.id=r.chapter_id JOIN volumes vo ON vo.id=c.volume_id
WHERE vo.project_id=? AND c.deleted_at IS NULL AND vo.deleted_at IS NULL ORDER BY r.day DESC,vo.order_key,c.order_key`,
          )
          .all(projectId),
        versions: rows.map((row) => ({
          versionId: row.versionId,
          volumeId: row.volumeId,
          volumeTitle: row.volumeTitle,
          chapterId: row.chapterId,
          chapterTitle: row.chapterTitle,
          versionTitle: row.versionTitle,
          wordCount: Number(row.wordCount),
          finalized: Number(row.finalized) === 1,
          createdAt: row.createdAt,
        })),
      });
    });
  }

  async exportVersions(
    raw: ExportVersionsInput,
    selectedDirectory: string,
  ): Promise<ExportVersionsResult> {
    const input = ExportVersionsInputSchema.parse(raw);
    if (new Set(input.versionIds).size !== input.versionIds.length) {
      throw new ImportExportServiceError(
        'EXPORT_VERSION_REQUIRED',
        'Each selected Version may appear only once.',
      );
    }
    const directory = await existingWritableDirectory(selectedDirectory);
    const fileName = safeFileName(input.fileName, input.format);
    const finalPath = path.join(directory, fileName);
    try {
      await stat(finalPath);
      throw new ImportExportServiceError(
        'EXPORT_TARGET_EXISTS',
        'The export target already exists and will not be overwritten.',
      );
    } catch (error) {
      if (error instanceof ImportExportServiceError) throw error;
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const versions = this.#workspace.readProject(input.projectId, (database) => {
      const rows = sqliteResult<ExportVersionRow[]>(
        database
          .prepare(
            `SELECT v.id AS versionId, vo.id AS volumeId, vo.title AS volumeTitle,
                  c.id AS chapterId, c.title AS chapterTitle, v.title AS versionTitle,
                  v.word_count AS wordCount, v.created_at AS createdAt,
                  CASE WHEN c.final_version_id = v.id THEN 1 ELSE 0 END AS finalized,
                  vo.order_key AS volumeOrder, c.order_key AS chapterOrder
             FROM versions v
             JOIN chapters c ON c.id = v.chapter_id
             JOIN volumes vo ON vo.id = c.volume_id
            WHERE vo.project_id = ? AND vo.deleted_at IS NULL AND c.deleted_at IS NULL
              AND v.id IN (${input.versionIds.map(() => '?').join(',')})
            ORDER BY vo.order_key, c.order_key, v.created_at, v.id`,
          )
          .all(input.projectId, ...input.versionIds),
      );
      if (rows.length !== input.versionIds.length) {
        throw new ImportExportServiceError(
          'EXPORT_VERSION_REQUIRED',
          'One or more selected Versions do not belong to the active project.',
        );
      }
      return rows.map((row) => ({
        chapterTitle: row.chapterTitle,
        volumeTitle: row.volumeTitle,
        versionTitle: row.versionTitle,
        createdAt: row.createdAt,
        blocks: sqliteResult<ExportBlockRow[]>(
          database
            .prepare(
              `SELECT block_type AS blockType, text, order_key AS orderKey
               FROM version_blocks WHERE version_id = ? ORDER BY order_key`,
            )
            .all(row.versionId),
        ),
      }));
    });
    const content = renderExportContent(
      input.format,
      versions,
      fileName.replace(/\.(?:epub|html)$/iu, ''),
    );
    const temporaryPath = path.join(directory, `.${fileName}.tmp-${this.#idFactory()}`);
    try {
      await this.#writeTarget(temporaryPath, content);
      this.#faultInjector?.('after-export-write');
      const written = await readFile(temporaryPath);
      if (sha256(written) !== sha256(content)) {
        throw new ImportExportServiceError(
          'EXPORT_WRITE_FAILED',
          'The temporary export failed content verification.',
        );
      }
      if (input.format === 'docx') {
        try {
          parseDocx(written, '导出验证', this.#idFactory);
        } catch (error) {
          throw new ImportExportServiceError(
            'EXPORT_WRITE_FAILED',
            'The temporary DOCX export failed package validation.',
            { cause: error },
          );
        }
      }
      await publishFileNoReplace(temporaryPath, finalPath);
      await syncDirectory(directory);
    } catch (error) {
      await rm(temporaryPath, { force: true });
      if (error instanceof ImportExportServiceError) throw error;
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        throw new ImportExportServiceError(
          'EXPORT_TARGET_EXISTS',
          'The export target already exists and will not be overwritten.',
          { cause: error },
        );
      }
      throw new ImportExportServiceError(
        'EXPORT_WRITE_FAILED',
        'The export could not be written atomically.',
        { cause: error },
      );
    }
    return ExportVersionsResultSchema.parse({
      projectId: input.projectId,
      versionIds: input.versionIds,
      format: input.format,
      fileName,
      filePath: finalPath,
      sizeBytes: content.byteLength,
      sha256: sha256(content),
    });
  }
}
