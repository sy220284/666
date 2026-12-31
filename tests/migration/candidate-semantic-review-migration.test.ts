import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { ConstraintPackageSchema } from '@worldforge/contracts';
import { describe, expect, it } from 'vitest';

import { openAppRuntime } from '../../packages/core-service/src/app-runtime.js';
import {
  latestMigrationVersion,
  loadMigrations,
} from '../../packages/core-service/src/database/index.js';
import { DraftService } from '../../packages/core-service/src/draft.js';
import { GenerationRunService } from '../../packages/core-service/src/generation-run.js';
import { ProjectStructureService } from '../../packages/core-service/src/project-structure.js';
import { ProjectWorkspaceService } from '../../packages/core-service/src/project-workspace.js';
import { materializeProjectMigrationsThrough } from '../../packages/testkit/src/index.js';

describe('M13 candidate semantic review migration 0039', () => {
  it('preserves an existing owned candidate result reference and protects the new review scope', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'worldforge-candidate-review-migration-'));
    const historical = path.join(root, 'migrations-v38');
    const currentMigrations = await loadMigrations('migrations/project', 'project');
    const parent = path.join(root, 'projects');
    const clock = { now: () => new Date('2026-07-18T03:30:00.000Z') };
    await mkdir(parent, { recursive: true });
    await materializeProjectMigrationsThrough(38, historical);
    const runtime = await openAppRuntime({
      databasePath: path.join(root, 'app.sqlite'),
      migrationsDirectory: 'migrations/app',
      recoveryDirectory: path.join(root, 'app-recovery'),
      appVersion: '0.1.0',
      clock,
    });
    const options = {
      projectMigrationRecoveryDirectory: path.join(root, 'recovery'),
      appVersion: '0.1.0',
      recentProjects: runtime.recentProjects,
      clock,
    };
    const old = new ProjectWorkspaceService({ ...options, projectMigrationsDirectory: historical });
    const next = new ProjectWorkspaceService({
      ...options,
      projectMigrationsDirectory: 'migrations/project',
    });
    try {
      const project = await old.create(
        randomUUID(),
        { name: 'Candidate Review migration', channel: '长篇' },
        parent,
      );
      const projectId = project.projectId;
      const chapterId = new ProjectStructureService(old).list(projectId).volumes[0]!.chapters[0]!
        .id;
      const draft = await new DraftService(old).open(randomUUID(), { projectId, chapterId });
      const runs = new GenerationRunService(old);
      const run = await runs.create(randomUUID(), {
        projectId,
        chapterId,
        runType: 'chapter',
        promptId: 'worldforge.chapter',
        promptVersion: 2,
        outputMode: 'structured',
        providerId: 'stub',
        actualModel: 'stub',
        supportStatus: 'unverified',
        baseDraftId: draft.draftId,
        baseDraftRevision: draft.revision,
        constraintPackage: ConstraintPackageSchema.parse({
          projectId,
          chapterId,
          taskType: 'chapter',
          snapshotSource: 'fallback_live_query',
          sections: { P0: [], P1: [], P2: [], P3: [], P4: [] },
          sourceVersionIds: [],
          estimatedTokens: 0,
          budget: { maxInputTokens: 32768, safetyMarginTokens: 2048, usableTokens: 30720 },
          contentHash: 'a'.repeat(64),
          constraintHash: 'b'.repeat(64),
          trimLog: [],
          conflicts: [],
        }),
      });
      await runs.markRunning(randomUUID(), { projectId, runId: run.runId });
      const result = await runs.completeProseCandidate(randomUUID(), {
        projectId,
        runId: run.runId,
        title: '历史建议稿',
        candidateType: 'full',
        completeness: 'complete',
        blocks: [{ blockType: 'paragraph', text: '历史建议稿正文。' }],
      });
      const candidateId = result.candidate.candidateId;
      await old.shutdown();
      const opened = await next.open(randomUUID(), { workspacePath: project.workspacePath });
      expect(opened.schemaVersion).toBe(latestMigrationVersion(currentMigrations));
      await next.shutdown();
      const database = new DatabaseSync(path.join(project.workspacePath, 'project.sqlite'));
      try {
        expect(
          database
            .prepare('SELECT result_type, result_id FROM generation_result_refs WHERE run_id = ?')
            .all(run.runId),
        ).toEqual([{ result_type: 'candidate', result_id: candidateId }]);
        expect(() =>
          database
            .prepare(
              'INSERT INTO generation_result_refs(run_id,result_type,result_id,candidate_kind,created_at) VALUES(?,?,?,?,?)',
            )
            .run(
              run.runId,
              'candidate_semantic_review',
              run.runId,
              null,
              clock.now().toISOString(),
            ),
        ).toThrow(/GENERATION_CANDIDATE_SEMANTIC_REVIEW_REF_INVALID/u);
        expect(() =>
          database
            .prepare(
              'INSERT INTO candidate_semantic_reviews(run_id,project_id,chapter_id,candidate_id,candidate_hash,authority_hash,review_json,reviewed_at) VALUES(?,?,?,?,?,?,?,?)',
            )
            .run(
              run.runId,
              projectId,
              chapterId,
              candidateId,
              'a'.repeat(64),
              'b'.repeat(64),
              '{}',
              clock.now().toISOString(),
            ),
        ).toThrow(/CANDIDATE_SEMANTIC_REVIEW_SCOPE_INVALID/u);
        expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      } finally {
        database.close();
      }
    } finally {
      await Promise.all([old.shutdown(), next.shutdown()]);
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
