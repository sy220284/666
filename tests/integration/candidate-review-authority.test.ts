import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import { candidateReviewAuthorityHash } from '../../packages/core-service/src/candidate-semantic-context.js';
import {
  cleanupCandidateApplyDirectories,
  closeCandidateApplyHarness,
  createCandidateApplyHarness,
  createTwoBlockDraft,
} from './candidate-apply-fixture.js';

afterEach(cleanupCandidateApplyDirectories);

describe('Candidate semantic review authority freshness', () => {
  it('ignores navigation changes but tracks actual project planning and Draft revisions', async () => {
    const harness = await createCandidateApplyHarness();
    try {
      const { project, chapter, draft } = await createTwoBlockDraft(harness);
      const projectId = project.projectId;
      const chapterId = chapter.id;
      const digest = () =>
        harness.workspace.readProject(projectId, (database) =>
          candidateReviewAuthorityHash(database, projectId, chapterId),
        );
      const original = digest();
      await harness.workspace.writeProject(randomUUID(), projectId, (database) =>
        database
          .prepare('INSERT INTO project_settings(setting_key,value_json,updated_at) VALUES(?,?,?)')
          .run(
            'writing.continuation',
            JSON.stringify({ chapterId, cursor: 24 }),
            '2026-07-18T03:31:00Z',
          ),
      );
      expect(digest()).toBe(original);
      await harness.workspace.writeProject(randomUUID(), projectId, (database) =>
        database
          .prepare(
            'INSERT INTO project_briefs(id,project_id,reading_promise,updated_at) VALUES(?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET reading_promise=excluded.reading_promise',
          )
          .run(randomUUID(), projectId, '明确新剧情阅读承诺', '2026-07-18T03:32:00Z'),
      );
      const revisedPlan = digest();
      expect(revisedPlan).not.toBe(original);
      const first = draft.blocks[0]!;
      await harness.drafts.applyPatch(randomUUID(), {
        projectId,
        chapterId,
        draftId: draft.draftId,
        baseRevision: draft.revision,
        operations: [
          {
            type: 'update',
            logicalBlockId: first.logicalBlockId,
            expectedHash: first.contentHash!,
            content: '作者修改第一段',
          },
        ],
      });
      expect(digest()).not.toBe(revisedPlan);
    } finally {
      await closeCandidateApplyHarness(harness);
    }
  });
});
