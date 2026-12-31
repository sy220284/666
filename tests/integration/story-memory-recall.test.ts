import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { openAppRuntime } from '../../packages/core-service/src/app-runtime.js';
import { HardenedConstraintPackageService } from '../../packages/core-service/src/constraint-package-hardening.js';
import { ProjectWorkspaceService } from '../../packages/core-service/src/project-workspace.js';
import { SearchIndexService } from '../../packages/core-service/src/search-index.js';

const timestamp = '2026-12-30T00:00:00.000Z';
const clock = { now: () => new Date(timestamp) };

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

describe('finalized long-form memory evidence', () => {
  it('recalls an alias 540 chapters later without future or superseded prose', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'worldforge-story-recall-'));
    const parent = path.join(root, 'projects');
    await mkdir(parent, { recursive: true });
    const runtime = await openAppRuntime({
      databasePath: path.join(root, 'app.sqlite'),
      migrationsDirectory: 'migrations/app',
      recoveryDirectory: path.join(root, 'app-recovery'),
      appVersion: '0.1.0',
      clock,
    });
    const workspace = new ProjectWorkspaceService({
      projectMigrationsDirectory: 'migrations/project',
      projectMigrationRecoveryDirectory: path.join(root, 'project-recovery'),
      appVersion: '0.1.0',
      recentProjects: runtime.recentProjects,
      clock,
    });
    try {
      const project = await workspace.create(
        randomUUID(),
        { name: '遥远的信物', channel: '悬疑长篇', initialStructure: 'blank' },
        parent,
      );
      const oldChapterId = randomUUID();
      const targetChapterId = randomUUID();
      const nearbyChapterId = randomUUID();
      const unfinishedChapterId = randomUUID();
      const unfinishedVersionId = randomUUID();
      const futureChapterId = randomUUID();
      const currentVersionId = randomUUID();
      const displacedVersionId = randomUUID();
      const oldBlockId = randomUUID();
      const clue = '陌生女孩收下那枚缺了一角的玉佩。';
      const oldBody = `${'夜色。'.repeat(350)}${clue}${'天明。'.repeat(350)}`;
      await workspace.writeProject(randomUUID(), project.projectId, (db) => {
        const volumeId = randomUUID();
        db.prepare(
          `INSERT INTO volumes(id, project_id, title, order_key, status, deleted_at)
           VALUES(?, ?, '卷一', 1024, 'writing', NULL)`,
        ).run(volumeId, project.projectId);
        const chapterInsert = db.prepare(
          `INSERT INTO chapters(id, volume_id, title, order_key, status,
              active_draft_id, final_version_id, deleted_at)
           VALUES(?, ?, ?, ?, 'outlined', NULL, NULL, NULL)`,
        );
        const draftInsert = db.prepare(
          `INSERT INTO drafts(id, chapter_id, status, revision, created_at, updated_at)
           VALUES(?, ?, 'active', 0, ?, ?)`,
        );
        const versionInsert = db.prepare(
          `INSERT INTO versions(id, chapter_id, source_draft_id, source_revision, version_type,
             parent_version_id, source_candidate_id, title, description, label,
             word_count, content_hash, created_at)
           VALUES(?, ?, ?, 0, 'manual', NULL, NULL, ?, '', NULL, ?, ?, ?)`,
        );
        const blockInsert = db.prepare(
          `INSERT INTO version_blocks(version_id, logical_block_id, order_key, block_type, text,
             attributes_json, source, locked, content_hash)
           VALUES(?, ?, 1024, 'paragraph', ?, '{}', 'manual', 0, ?)`,
        );
        for (let chapter = 1; chapter <= 561; chapter += 1) {
          const chapterId =
            chapter === 19
              ? unfinishedChapterId
              : chapter === 20
                ? oldChapterId
                : chapter === 21
                  ? nearbyChapterId
                  : chapter === 560
                    ? targetChapterId
                    : chapter === 561
                      ? futureChapterId
                      : randomUUID();
          chapterInsert.run(chapterId, volumeId, `第${chapter}章`, chapter * 1024);
          if (chapter !== 19 && chapter !== 20 && chapter !== 561) continue;
          const draftId = randomUUID();
          draftInsert.run(draftId, chapterId, timestamp, timestamp);
          db.prepare('UPDATE chapters SET active_draft_id = ? WHERE id = ?').run(
            draftId,
            chapterId,
          );
          const body =
            chapter === 19
              ? '未定稿的蓝色风铃。'
              : chapter === 20
                ? oldBody
                : '银羽使在未来章透露最终身份。';
          const versionId =
            chapter === 19 ? unfinishedVersionId : chapter === 20 ? currentVersionId : randomUUID();
          versionInsert.run(
            versionId,
            chapterId,
            draftId,
            '定稿',
            body.length,
            hash(body),
            timestamp,
          );
          blockInsert.run(versionId, chapter === 20 ? oldBlockId : randomUUID(), body, hash(body));
          if (chapter !== 19) {
            db.prepare(
              "UPDATE chapters SET final_version_id = ?, status = 'finalized' WHERE id = ?",
            ).run(versionId, chapterId);
          }
          if (chapter === 20) {
            const displaced = '银羽使的废弃设定是一把金钥匙。';
            versionInsert.run(
              displacedVersionId,
              chapterId,
              draftId,
              '废稿',
              displaced.length,
              hash(displaced),
              timestamp,
            );
            blockInsert.run(displacedVersionId, randomUUID(), displaced, hash(displaced));
          }
        }
        db.prepare(
          `INSERT INTO entities(id, project_id, entity_type, name, aliases_json, summary, status, created_at, updated_at)
           VALUES(?, ?, 'character', '银羽使', ?, '', 'active', ?, ?)`,
        ).run(randomUUID(), project.projectId, JSON.stringify(['陌生女孩']), timestamp, timestamp);
      });
      const constraints = new HardenedConstraintPackageService(workspace);
      const input = {
        projectId: project.projectId,
        chapterId: targetChapterId,
        taskType: 'chapter' as const,
        query: '银羽使归来',
        maxSupplementalResults: 0,
      };
      const near = constraints.build({ ...input, chapterId: nearbyChapterId });
      expect(Object.values(near.sections).flat()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceType: 'supplemental_search',
            sourceVersionId: currentVersionId,
            content: expect.stringContaining(clue),
          }),
        ]),
      );
      const result = constraints.build(input);
      const evidence = Object.values(result.sections)
        .flat()
        .filter((source) => source.sourceType === 'supplemental_search');
      expect(evidence).toHaveLength(1);
      expect(evidence[0]).toMatchObject({
        chapterId: oldChapterId,
        sourceVersionId: currentVersionId,
        temporalStatus: 'historical',
      });
      expect(evidence[0]!.sourceId).toContain(oldBlockId);
      expect(evidence[0]!.content).toContain(clue);
      expect(evidence[0]!.content.length).toBeLessThanOrEqual(640);
      expect(JSON.stringify(result)).not.toContain('最终身份');
      expect(JSON.stringify(result)).not.toContain('金钥匙');
      expect(result.sourceVersionIds).not.toContain(displacedVersionId);
      const constrained = constraints.build({
        ...input,
        maxInputTokens: 512,
        safetyMarginTokens: 0,
      });
      expect(constrained.estimatedTokens).toBeLessThanOrEqual(constrained.budget.usableTokens);
      const unrelated = constraints.build({ ...input, query: '无人荒岛' });
      expect(
        Object.values(unrelated.sections)
          .flat()
          .some((source) => source.sourceType === 'supplemental_search'),
      ).toBe(false);
      await new SearchIndexService(workspace, { clock }).rebuild(randomUUID(), project.projectId);
      const withSupplementalSearch = constraints.build({
        ...input,
        query: '银羽使',
        maxSupplementalResults: 20,
      });
      expect(JSON.stringify(withSupplementalSearch)).not.toContain('金钥匙');
      expect(JSON.stringify(withSupplementalSearch)).not.toContain('最终身份');
      const unfinished = constraints.build({
        ...input,
        query: '蓝色风铃',
        maxSupplementalResults: 20,
      });
      expect(Object.values(unfinished.sections).flat()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceVersionId: unfinishedVersionId,
            label: expect.stringContaining('未定稿参考（非确认事实）'),
            temporalStatus: 'historical',
          }),
        ]),
      );
      await workspace.writeProject(randomUUID(), project.projectId, (db) => {
        const foreshadowingId = randomUUID();
        db.prepare(
          `INSERT INTO foreshadowings(id, project_id, title, description, status, reveal_from_chapter_id,
             reveal_by_chapter_id, created_at, updated_at)
           VALUES(?, ?, '缺角玉佩', '', 'planted', ?, ?, ?, ?)`,
        ).run(
          foreshadowingId,
          project.projectId,
          targetChapterId,
          targetChapterId,
          timestamp,
          timestamp,
        );
        db.prepare(
          `INSERT INTO foreshadowing_chapters(project_id, foreshadowing_id, chapter_id, role, created_at)
           VALUES(?, ?, ?, 'plant', ?)`,
        ).run(project.projectId, foreshadowingId, oldChapterId, timestamp);
      });
      const dependencyResult = constraints.build({ ...input, query: '无人荒岛' });
      const dependencyEvidence = Object.values(dependencyResult.sections)
        .flat()
        .find((source) => source.sourceType === 'supplemental_search');
      expect(dependencyEvidence?.content).toContain(clue);
      expect(dependencyEvidence?.sourceVersionId).toBe(currentVersionId);

      // Switch the authoritative version without rebuilding the supplemental index.
      await workspace.writeProject(randomUUID(), project.projectId, (db) => {
        db.prepare('UPDATE chapters SET final_version_id = ? WHERE id = ?').run(
          displacedVersionId,
          oldChapterId,
        );
      });
      const revised = constraints.build({ ...input, query: '银羽使', maxSupplementalResults: 20 });
      expect(Object.values(revised.sections).flat()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            chapterId: oldChapterId,
            sourceVersionId: displacedVersionId,
            content: expect.stringContaining('金钥匙'),
          }),
        ]),
      );
      expect(revised.sourceVersionIds).not.toContain(currentVersionId);
      expect(JSON.stringify(revised.sections)).not.toContain(clue);
      expect(JSON.stringify(revised.sections)).not.toContain('最终身份');
    } finally {
      await workspace.shutdown();
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
