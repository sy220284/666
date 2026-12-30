import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import { SceneBeatService } from '../../packages/core-service/src/scene-beat.js';
import {
  cleanupContinuityHarnesses,
  closeContinuityHarness,
  createContinuityHarness,
  hardeningClock,
  seedContinuity,
} from './continuity-hardening-harness.js';

afterEach(cleanupContinuityHarnesses);

describe('读者节奏证据与建议', () => {
  it('区分铺垫、已规划转折、当前稿文字与章末信息差，并随正文变化重新分析', async () => {
    const harness = await createContinuityHarness();
    try {
      const seeded = await seedContinuity(harness);
      const projectId = seeded.project.projectId;
      const beats = new SceneBeatService(harness.workspace, { clock: hardeningClock });
      const write = async (chapterId: string, content: string) => {
        const draft = await harness.drafts.open(randomUUID(), { projectId, chapterId });
        const block = draft.blocks[0]!;
        return harness.drafts.applyPatch(randomUUID(), {
          projectId,
          chapterId,
          draftId: draft.draftId,
          baseRevision: draft.revision,
          operations: [
            {
              type: 'update',
              logicalBlockId: block.logicalBlockId,
              expectedHash: block.contentHash!,
              content,
            },
          ],
        });
      };
      await write(seeded.chapter1.id, '他想等朋友回来，问道：“你今天吃饭了吗？”');
      const second = await write(
        seeded.chapter2.id,
        '守卫交出密封的信。棺材里躺着的那个人，和他长得一模一样。',
      );
      await write(seeded.chapter3.id, '守卫交出密封的信。他们继续走路。');
      const createBeat = (
        chapterId: string,
        title: string,
        expectedResult: string,
        beatType: 'setup' | 'climax' | 'turn',
      ) =>
        beats.create(randomUUID(), {
          projectId,
          chapterId,
          plotNodeId: null,
          title,
          goal: '取得调查线索',
          coreConflict: '守卫拒绝透露消息',
          expectedResult,
          beatType,
          wordTargetPercent: 50,
          required: true,
          characterIds: [],
          locationIds: [],
        });
      await createBeat(seeded.chapter1.id, '等待线索', '', 'setup');
      const secondBeats = await createBeat(
        seeded.chapter2.id,
        '取得线索',
        '守卫交出密封的信',
        'climax',
      );
      await beats.setBlockLinks(randomUUID(), {
        projectId,
        sceneBeatId: secondBeats.beats[0]!.id,
        logicalBlockIds: [second.blocks[0]!.logicalBlockId],
      });
      await createBeat(seeded.chapter3.id, '再取得线索', '守卫交出密封的信', 'turn');

      const catalog = await harness.narrative.saveForeshadowing(randomUUID(), {
        projectId,
        authority: 'author',
        foreshadowingId: null,
        title: '守卫保留的秘密',
        description: '信件曾经被藏起。',
        revealFromChapterId: seeded.chapter2.id,
        revealByChapterId: seeded.chapter2.id,
        chapterLinks: [
          { chapterId: seeded.chapter1.id, role: 'plant' },
          { chapterId: seeded.chapter2.id, role: 'reveal' },
        ],
        relations: [],
      });
      const clue = catalog.foreshadowings[0]!;
      const planned = await harness.rhythm.get(randomUUID(), projectId);
      expect(planned.chapters[1]?.readerEvidence.recordedRevealCount).toBe(0);
      for (const status of ['planted', 'revealed'] as const) {
        await harness.narrative.transitionForeshadowing(randomUUID(), {
          projectId,
          authority: 'author',
          foreshadowingId: clue.id,
          status,
        });
      }

      const result = await harness.rhythm.run(randomUUID(), projectId);
      const chapter = (ordinal: number) => result.chapters.find((item) => item.ordinal === ordinal);
      expect(chapter(1)).toMatchObject({
        excitementBeatCount: 0,
        endingHookDetected: false,
        readerEvidence: {
          tensionBeatCount: 1,
          plannedOutcomeCount: 0,
          recordedRevealCount: 0,
          hook: { status: 'uncertain' },
        },
      });
      expect(chapter(2)).toMatchObject({
        excitementBeatCount: 1,
        endingHookDetected: true,
        readerEvidence: {
          matchedOutcomeCount: 1,
          plannedOutcomeCount: 1,
          recordedRevealCount: 1,
          hook: {
            status: 'candidate',
            excerpt: expect.stringContaining('一模一样'),
          },
        },
      });
      expect(chapter(3)).toMatchObject({
        excitementBeatCount: 0,
        endingHookDetected: false,
        readerEvidence: {
          plannedOutcomeCount: 1,
          matchedOutcomeCount: 0,
          repeatedOutcomeCount: 1,
        },
      });
      expect(chapter(4)?.readerEvidence.hook.status).toBe('no_text');
      expect(result.suggestions.some((item) => item.kind === 'excitement_density')).toBe(false);
      expect(
        result.suggestions.find((item) => item.suggestionId === `golden:${seeded.chapter1.id}`),
      ).toMatchObject({ kind: 'golden_three', priority: 'P3' });
      expect(
        result.suggestions.find((item) => item.suggestionId === `repeat:${seeded.chapter3.id}`),
      ).toMatchObject({ kind: 'repeated_outcome', priority: 'P3' });

      await write(seeded.chapter2.id, '守卫一直没有打开信封。');
      const changed = await harness.rhythm.get(randomUUID(), projectId);
      expect(changed.chapters.find((item) => item.ordinal === 2)).toMatchObject({
        excitementBeatCount: 0,
        endingHookDetected: false,
        readerEvidence: { matchedOutcomeCount: 0, plannedOutcomeCount: 1 },
      });
      expect(changed.suggestions.every((item) => item.priority === 'P3')).toBe(true);
    } finally {
      await closeContinuityHarness(harness);
    }
  });
});
