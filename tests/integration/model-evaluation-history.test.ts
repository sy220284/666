import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { type ModelEvaluationReport } from '@worldforge/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { ModelEvaluationHistory } from '../../packages/core-service/src/model-evaluation-history.js';
import { ModelEvaluationService } from '../../packages/core-service/src/model-evaluation-service.js';
import { GenerationRunService } from '../../packages/core-service/src/generation-run.js';
import { ProjectWorkspaceService } from '../../packages/core-service/src/project-workspace.js';
import { RecoveryService } from '../../packages/core-service/src/recovery.js';
import { TaskProtocol } from '../../packages/core-service/src/task-protocol.js';
import { materializeProjectMigrationsThrough } from '../../packages/testkit/src/index.js';
import {
  cleanupCandidateApplyDirectories,
  closeCandidateApplyHarness,
  createCandidateApplyHarness,
  createTwoBlockDraft,
} from './candidate-apply-fixture.js';

function report(projectId: string, state: ModelEvaluationReport['state']): ModelEvaluationReport {
  return {
    evaluationId: randomUUID(),
    projectId,
    providerId: 'test-writer',
    model: 'writer',
    providerUpdatedAt: '2026-12-30T01:00:00.000Z',
    fixtureSetVersion: 'chapter-adaptation-v1',
    promptId: 'worldforge.chapter',
    promptVersion: 2,
    state,
    startedAt: '2026-12-30T01:00:00.000Z',
    total: 6,
    samples: [
      {
        id: 'sample-one',
        label: '试写片段',
        schemaValid: true,
        contentValid: true,
        characters: 180,
        excerpt: '这是原有的试写片段。',
        issues: [],
      },
    ],
  };
}
afterEach(cleanupCandidateApplyDirectories);
describe('模型试写历史的本地持久化与恢复', () => {
  it.each(['running', 'saving'] as const)(
    '将中断的%s回执标记未完成，保留已收到片段且不恢复模型调用',
    async (state) => {
      const harness = await createCandidateApplyHarness();
      try {
        const { project } = await createTwoBlockDraft(harness);
        const value = report(project.projectId, state);
        await new ModelEvaluationHistory(harness.workspace).save(value, 'private-config-key');
        const service = new ModelEvaluationService(
          harness.workspace,
          new GenerationRunService(harness.workspace),
          new TaskProtocol(),
        );
        expect(service.list(project.projectId)).toEqual([
          { ...value, state: 'failed', errorCode: 'AI_STREAM_INTERRUPTED_009' },
        ]);
        expect(
          service.execute(
            randomUUID(),
            { action: 'read', projectId: project.projectId, evaluationId: value.evaluationId },
            null,
            null,
          ),
        ).toMatchObject({ state: 'failed', samples: value.samples });
        expect(
          harness.workspace.readProject(project.projectId, (db) =>
            JSON.stringify(db.prepare('SELECT * FROM model_evaluation_runs').all()),
          ),
        ).not.toContain('private-config-key');
        expect(
          new GenerationRunService(harness.workspace).getModelSupport({
            projectId: project.projectId,
            providerId: 'test-writer',
            model: 'writer',
            taskType: 'chapter',
            promptId: 'worldforge.chapter',
            promptVersion: 2,
          }).status,
        ).toBe('unverified');
      } finally {
        await closeCandidateApplyHarness(harness);
      }
    },
  );

  it('恢复副本保留精确回执并重映射项目，不读取原项目或晋升当前能力', async () => {
    const harness = await createCandidateApplyHarness();
    try {
      const { project } = await createTwoBlockDraft(harness);
      const value = {
        ...report(project.projectId, 'completed'),
        finishedAt: '2026-12-30T01:00:12.000Z',
      };
      await new ModelEvaluationHistory(harness.workspace).save(value, 'trial');
      const recovery = new RecoveryService(harness.workspace, {
        backupRootDirectory: path.join(harness.parent, 'backups'),
      });
      const checkpoint = await recovery.createOperationCheckpoint(randomUUID(), {
        projectId: project.projectId,
        operation: 'replace',
      });
      const destination = path.join(harness.parent, 'copies');
      await mkdir(destination);
      const copy = await recovery.restoreCheckpoint(
        randomUUID(),
        { projectId: project.projectId, backupId: checkpoint.backupId },
        destination,
      );
      await harness.workspace.shutdown();
      await harness.workspace.open(randomUUID(), { workspacePath: copy.workspacePath });
      const service = new ModelEvaluationService(
        harness.workspace,
        new GenerationRunService(harness.workspace),
        new TaskProtocol(),
      );
      expect(service.list(copy.projectId)).toEqual([{ ...value, projectId: copy.projectId }]);
      expect(() => service.list(project.projectId)).toThrow();
      expect(
        harness.workspace.readProject(copy.projectId, (db) =>
          db.prepare('PRAGMA foreign_key_check').all(),
        ),
      ).toEqual([]);
    } finally {
      await closeCandidateApplyHarness(harness);
    }
  });

  it('43升级44不重建虚构历史，已有作品和正文保持原样', async () => {
    const harness = await createCandidateApplyHarness();
    const oldMigrations = path.join(harness.parent, 'migrations43');
    await materializeProjectMigrationsThrough(43, oldMigrations);
    const old = new ProjectWorkspaceService({
      projectMigrationsDirectory: oldMigrations,
      projectMigrationRecoveryDirectory: path.join(harness.parent, 'recovery43'),
      appVersion: '0.1.0',
      recentProjects: harness.appRuntime.recentProjects,
    });
    try {
      const original = await old.create(
        randomUUID(),
        { name: '历史作品', channel: '长篇' },
        harness.parent,
      );
      expect(new ModelEvaluationHistory(old).list(original.projectId)).toEqual([]);
      await old.shutdown();
      const upgraded = await harness.workspace.open(randomUUID(), {
        workspacePath: original.workspacePath,
      });
      expect(upgraded.schemaVersion).toBe(44);
      expect(upgraded.name).toBe('历史作品');
      expect(new ModelEvaluationHistory(harness.workspace).list(original.projectId)).toEqual([]);
      expect(harness.structure.list(original.projectId).volumes[0]?.chapters).toHaveLength(1);
    } finally {
      await old.shutdown();
      await closeCandidateApplyHarness(harness);
    }
  });
});
