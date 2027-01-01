import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import {
  cleanupContinuityHarnesses,
  closeContinuityHarness,
  createContinuityHarness,
  seedContinuity,
} from './continuity-hardening-harness.js';

afterEach(async () => {
  await cleanupContinuityHarnesses();
});

describe('M3-05 foreshadowing lifecycle', () => {
  it('tracks reveal windows, dependency blocking, search, and legal author transitions', async () => {
    const harness = await createContinuityHarness();
    try {
      const seeded = await seedContinuity(harness);
      let catalog = await harness.narrative.saveForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: null,
        title: '旧钥匙',
        description: '先回收的前置伏笔',
        revealFromChapterId: seeded.chapter1.id,
        revealByChapterId: seeded.chapter2.id,
        chapterLinks: [{ chapterId: seeded.chapter1.id, role: 'plant' }],
        relations: [],
      });
      const dependency = catalog.foreshadowings.find((item) => item.title === '旧钥匙')!;
      catalog = await harness.narrative.saveForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: null,
        title: '密室真相',
        description: '依赖旧钥匙',
        revealFromChapterId: seeded.chapter2.id,
        revealByChapterId: seeded.chapter3.id,
        chapterLinks: [{ chapterId: seeded.chapter2.id, role: 'reinforce' }],
        relations: [{ targetForeshadowingId: dependency.id, kind: 'depends_on' }],
      });
      const dependent = catalog.foreshadowings.find((item) => item.title === '密室真相')!;

      await harness.narrative.transitionForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: dependent.id,
        status: 'planted',
      });
      await expect(
        harness.narrative.transitionForeshadowing(randomUUID(), {
          projectId: seeded.project.projectId,
          authority: 'author',
          foreshadowingId: dependent.id,
          status: 'revealed',
        }),
      ).rejects.toMatchObject({ code: 'NARRATIVE_CONFLICT' });

      for (const status of ['planted', 'revealed'] as const) {
        await harness.narrative.transitionForeshadowing(randomUUID(), {
          projectId: seeded.project.projectId,
          authority: 'author',
          foreshadowingId: dependency.id,
          status,
        });
      }
      catalog = await harness.narrative.transitionForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: dependent.id,
        status: 'revealed',
      });
      expect(catalog.foreshadowings.find((item) => item.id === dependent.id)?.status).toBe(
        'revealed',
      );

      const search = harness.narrative.list({
        projectId: seeded.project.projectId,
        query: '旧钥匙',
        includeResolved: true,
        referenceChapterId: seeded.chapter4.id,
      });
      const searchTitles = search.foreshadowings.map((item) => item.title);
      expect(searchTitles).toHaveLength(2);
      expect(searchTitles).toEqual(expect.arrayContaining(['旧钥匙', '密室真相']));

      catalog = await harness.narrative.saveForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: null,
        title: '逾期线索',
        description: '',
        revealFromChapterId: seeded.chapter2.id,
        revealByChapterId: seeded.chapter3.id,
        chapterLinks: [],
        relations: [],
      });
      const overdue = catalog.foreshadowings.find((item) => item.title === '逾期线索')!;

      const attentionAt = (referenceChapterId: string) =>
        harness.narrative
          .list({
            projectId: seeded.project.projectId,
            query: '逾期线索',
            includeResolved: true,
            referenceChapterId,
          })
          .foreshadowings.find((item) => item.id === overdue.id)?.attention;
      expect(
        [seeded.chapter1, seeded.chapter2, seeded.chapter3, seeded.chapter4, seeded.chapter1].map(
          (chapter) => attentionAt(chapter.id),
        ),
      ).toEqual(['none', 'due', 'due', 'overdue', 'none']);
      const atChapter4 = harness.narrative.list({
        projectId: seeded.project.projectId,
        query: '逾期线索',
        includeResolved: true,
        referenceChapterId: seeded.chapter4.id,
      });
      expect(atChapter4.foreshadowings.find((item) => item.id === overdue.id)?.attention).toBe(
        'overdue',
      );
    } finally {
      await closeContinuityHarness(harness);
    }
  });

  it('rejects dependency cycles, mutex conflicts, invalid windows and AI writes', async () => {
    const harness = await createContinuityHarness();
    try {
      const seeded = await seedContinuity(harness);
      await expect(
        harness.narrative.saveForeshadowing(randomUUID(), {
          projectId: seeded.project.projectId,
          authority: 'author',
          foreshadowingId: null,
          title: '反向窗口',
          description: '',
          revealFromChapterId: seeded.chapter3.id,
          revealByChapterId: seeded.chapter2.id,
          chapterLinks: [],
          relations: [],
        }),
      ).rejects.toMatchObject({ code: 'NARRATIVE_INVALID' });

      let catalog = await harness.narrative.saveForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: null,
        title: '甲',
        description: '',
        revealFromChapterId: null,
        revealByChapterId: null,
        chapterLinks: [],
        relations: [],
      });
      const first = catalog.foreshadowings.find((item) => item.title === '甲')!;
      await expect(
        harness.narrative.saveForeshadowing(randomUUID(), {
          projectId: seeded.project.projectId,
          authority: 'author',
          foreshadowingId: first.id,
          title: first.title,
          description: first.description,
          revealFromChapterId: null,
          revealByChapterId: null,
          chapterLinks: [],
          relations: [{ targetForeshadowingId: first.id, kind: 'depends_on' }],
        }),
      ).rejects.toMatchObject({ code: 'NARRATIVE_INVALID' });

      catalog = await harness.narrative.saveForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: null,
        title: '乙',
        description: '',
        revealFromChapterId: null,
        revealByChapterId: null,
        chapterLinks: [],
        relations: [{ targetForeshadowingId: first.id, kind: 'depends_on' }],
      });
      const second = catalog.foreshadowings.find((item) => item.title === '乙')!;
      await expect(
        harness.narrative.saveForeshadowing(randomUUID(), {
          projectId: seeded.project.projectId,
          authority: 'author',
          foreshadowingId: first.id,
          title: first.title,
          description: first.description,
          revealFromChapterId: null,
          revealByChapterId: null,
          chapterLinks: [],
          relations: [{ targetForeshadowingId: second.id, kind: 'depends_on' }],
        }),
      ).rejects.toMatchObject({ code: 'NARRATIVE_CONFLICT' });

      catalog = await harness.narrative.saveForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: first.id,
        title: first.title,
        description: first.description,
        revealFromChapterId: null,
        revealByChapterId: null,
        chapterLinks: [],
        relations: [{ targetForeshadowingId: second.id, kind: 'mutually_exclusive' }],
      });
      await harness.narrative.transitionForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: first.id,
        status: 'planted',
      });
      await expect(
        harness.narrative.transitionForeshadowing(randomUUID(), {
          projectId: seeded.project.projectId,
          authority: 'author',
          foreshadowingId: second.id,
          status: 'planted',
        }),
      ).rejects.toMatchObject({ code: 'NARRATIVE_CONFLICT' });

      catalog = await harness.narrative.saveForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: null,
        title: '丙',
        description: '',
        revealFromChapterId: null,
        revealByChapterId: null,
        chapterLinks: [],
        relations: [],
      });
      const third = catalog.foreshadowings.find((item) => item.title === '丙')!;
      await harness.narrative.transitionForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: third.id,
        status: 'planted',
      });
      await expect(
        harness.narrative.saveForeshadowing(randomUUID(), {
          projectId: seeded.project.projectId,
          authority: 'author',
          foreshadowingId: first.id,
          title: first.title,
          description: first.description,
          revealFromChapterId: null,
          revealByChapterId: null,
          chapterLinks: [],
          relations: [{ targetForeshadowingId: third.id, kind: 'mutually_exclusive' }],
        }),
      ).rejects.toMatchObject({ code: 'NARRATIVE_CONFLICT' });

      catalog = await harness.narrative.saveForeshadowing(randomUUID(), {
        projectId: seeded.project.projectId,
        authority: 'author',
        foreshadowingId: first.id,
        title: first.title,
        description: first.description,
        revealFromChapterId: null,
        revealByChapterId: null,
        chapterLinks: [{ chapterId: seeded.chapter2.id, role: 'reinforce' }],
        relations: [{ targetForeshadowingId: third.id, kind: 'reinforces' }],
      });
      expect(catalog.foreshadowings.find((item) => item.id === first.id)).toMatchObject({
        chapterLinks: [{ chapterId: seeded.chapter2.id, role: 'reinforce' }],
        relations: [{ targetForeshadowingId: third.id, kind: 'reinforces' }],
      });

      for (const status of ['planned', 'revealed', 'cancelled', 'planned'] as const) {
        catalog = await harness.narrative.transitionForeshadowing(randomUUID(), {
          projectId: seeded.project.projectId,
          authority: 'author',
          foreshadowingId: first.id,
          status,
        });
        expect(catalog.foreshadowings.find((item) => item.id === first.id)?.status).toBe(status);
      }
      await expect(
        harness.narrative.transitionForeshadowing(randomUUID(), {
          projectId: seeded.project.projectId,
          authority: 'ai',
          foreshadowingId: second.id,
          status: 'planted',
        }),
      ).rejects.toMatchObject({ code: 'NARRATIVE_AUTHOR_REQUIRED' });
      await expect(
        harness.narrative.saveForeshadowing(randomUUID(), {
          projectId: seeded.project.projectId,
          authority: 'ai',
          foreshadowingId: null,
          title: 'AI不得写入',
          description: '',
          revealFromChapterId: null,
          revealByChapterId: null,
          chapterLinks: [],
          relations: [],
        }),
      ).rejects.toMatchObject({ code: 'NARRATIVE_AUTHOR_REQUIRED' });
      expect(catalog.foreshadowings.some((item) => item.title === 'AI不得写入')).toBe(false);
    } finally {
      await closeContinuityHarness(harness);
    }
  });
});
