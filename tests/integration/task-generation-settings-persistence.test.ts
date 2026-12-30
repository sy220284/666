import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { LongformAiService } from '../../packages/core-service/src/longform-ai-service.js';
import {
  cleanupCandidateApplyDirectories,
  closeCandidateApplyHarness,
  createCandidateApplyHarness,
  createTwoBlockDraft,
} from './candidate-apply-fixture.js';

afterEach(cleanupCandidateApplyDirectories);

describe('创作参数随作品持久化', () => {
  it('roundtrips all eight routes and rejects a stale overwrite without erasing older settings', async () => {
    const harness = await createCandidateApplyHarness();
    try {
      const { project } = await createTwoBlockDraft(harness);
      const service = new LongformAiService(harness.workspace);
      const original = service.getSettings(project.projectId);
      expect(original.taskRoutes).toEqual([]);
      const taskTypes = [
        'skeleton',
        'chapter',
        'rewrite',
        'merge',
        'validate',
        'state_extract',
        'idea_explore',
        'journal_summarize',
      ] as const;
      const taskRoutes = taskTypes.map((taskType, index) => ({
        taskType,
        primaryProviderId: null,
        fallbackProviderIds: [],
        minimumSupport: 'unverified' as const,
        parameters: { temperature: index / 10, maxOutputTokens: 1024 + index * 512 },
      }));
      const saved = await service.updateSettings(randomUUID(), {
        projectId: project.projectId,
        authority: 'author',
        expectedUpdatedAt: original.updatedAt,
        settings: { schemaVersion: 1, activeStyleProfileId: null, styleProfiles: [], taskRoutes },
      });
      const freshReader = new LongformAiService(harness.workspace);
      expect(freshReader.getSettings(project.projectId)).toEqual(saved);
      expect(saved.taskRoutes).toEqual(taskRoutes);
      await expect(
        service.updateSettings(randomUUID(), {
          projectId: project.projectId,
          authority: 'author',
          expectedUpdatedAt: null,
          settings: {
            schemaVersion: 1,
            activeStyleProfileId: null,
            styleProfiles: [],
            taskRoutes: [],
          },
        }),
      ).rejects.toMatchObject({ code: 'LONGFORM_SETTINGS_CONFLICT' });
      expect(freshReader.getSettings(project.projectId).taskRoutes).toEqual(taskRoutes);
    } finally {
      await closeCandidateApplyHarness(harness);
    }
  });
});
