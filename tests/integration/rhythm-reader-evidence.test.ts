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

describe('写作统计边界', () => {
  it('统计正文变化，场景安排、结尾和伏笔状态不产生创作评价', async () => {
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
      expect(planned.chapters[1]).not.toHaveProperty('readerEvidence');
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
      expect(result.chapters).toEqual(planned.chapters);
      for (const entry of result.chapters) {
        expect(Object.keys(entry).sort()).toEqual([
          'chapterId',
          'characterCount',
          'ordinal',
          'title',
        ]);
      }
      expect(chapter(4)?.characterCount).toBe(0);
      expect(result.suggestions.every((item) => item.kind === 'update_pace')).toBe(true);
      await write(seeded.chapter2.id, '守卫一直没有打开信封。');
      const changed = await harness.rhythm.get(randomUUID(), projectId);
      expect(changed.chapters.find((item) => item.ordinal === 2)?.characterCount).toBe(
        Array.from('守卫一直没有打开信封。').length,
      );
    } finally {
      await closeContinuityHarness(harness);
    }
  });
});
