import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import { HardenedConstraintPackageService } from '../../packages/core-service/src/constraint-package-hardening.js';
import {
  cleanupContinuityHarnesses,
  closeContinuityHarness,
  createContinuityHarness,
  seedContinuity,
} from './continuity-hardening-harness.js';

afterEach(async () => {
  await cleanupContinuityHarnesses();
});

describe('创作因果约束与章节计划', () => {
  it('rejects moving a prerequisite behind its existing consequence and retains the original event', async () => {
    const harness = await createContinuityHarness();
    try {
      const seeded = await seedContinuity(harness);
      const projectId = seeded.project.projectId;
      const common = {
        projectId,
        authority: 'author' as const,
        precision: 'day' as const,
        endValue: null,
        locationId: null,
        description: '',
        participantIds: [],
        witnessIds: [],
        subjectIds: [],
      };
      const initial = await harness.continuity.saveTimelineEvent(randomUUID(), {
        ...common,
        eventId: null,
        title: '拿到钥匙',
        chapterId: seeded.chapter1.id,
        startValue: '2026-07-20',
        dependencyIds: [],
      });
      const prerequisite = initial.timelineEvents.find((event) => event.title === '拿到钥匙')!;
      const linked = await harness.continuity.saveTimelineEvent(randomUUID(), {
        ...common,
        eventId: null,
        title: '打开密室',
        chapterId: seeded.chapter2.id,
        startValue: '2026-07-21',
        dependencyIds: [prerequisite.id],
      });
      const consequence = linked.timelineEvents.find((event) => event.title === '打开密室')!;
      await expect(
        harness.continuity.saveTimelineEvent(randomUUID(), {
          ...common,
          eventId: prerequisite.id,
          title: prerequisite.title,
          chapterId: seeded.chapter1.id,
          startValue: '2026-07-22',
          dependencyIds: [],
        }),
      ).rejects.toMatchObject({ code: 'CONTINUITY_CONFLICT' });
      expect(
        harness.continuity
          .list({
            projectId,
            query: '',
            includeHistory: true,
            includeArchivedEvents: false,
            effectiveAtChapterId: null,
          })
          .timelineEvents.find((event) => event.id === prerequisite.id)?.startValue,
      ).toBe('2026-07-20');
      const constraints = new HardenedConstraintPackageService(harness.workspace);
      const earlier = constraints.build({
        projectId,
        chapterId: seeded.chapter1.id,
        taskType: 'chapter',
        maxSupplementalResults: 0,
      });
      const event = earlier.sections.P2.find((source) => source.sourceId === prerequisite.id);
      expect(event?.sourceType).toBe('timeline_event');
      expect(JSON.parse(event!.content)).toMatchObject({
        authorPlanOnly: true,
        consequences: [{ id: consequence.id, temporalStatus: 'upcoming' }],
      });
      const later = constraints.build({
        projectId,
        chapterId: seeded.chapter2.id,
        taskType: 'chapter',
        maxSupplementalResults: 0,
      });
      expect(
        JSON.parse(later.sections.P2.find((source) => source.sourceId === consequence.id)!.content),
      ).toMatchObject({
        prerequisites: [{ id: prerequisite.id, temporalStatus: 'current' }],
      });
    } finally {
      await closeContinuityHarness(harness);
    }
  });

  it('does not satisfy an early character milestone using a later confirmed experience', async () => {
    const harness = await createContinuityHarness();
    try {
      const seeded = await seedContinuity(harness);
      const projectId = seeded.project.projectId;
      const arcs = await harness.narrative.saveCharacterArc(randomUUID(), {
        projectId,
        authority: 'author',
        arcId: null,
        characterId: seeded.character.id,
        title: '重新信任',
        arcType: 'growth',
        customType: null,
        status: 'active',
        authorIntent: '受到帮助后才愿意相信他人',
      });
      const arc = arcs.characterArcs[0]!;
      const earlier = await harness.narrative.saveArcMilestone(randomUUID(), {
        projectId,
        authority: 'author',
        milestoneId: null,
        arcId: arc.id,
        title: '获得帮助',
        description: '',
        sortIndex: 1,
        plannedChapterId: seeded.chapter3.id,
        dependencyMilestoneIds: [],
        dependencyTimelineEventIds: [],
      });
      const prerequisite = earlier.characterArcs[0]!.milestones[0]!;
      await harness.narrative.transitionArcMilestone(randomUUID(), {
        projectId,
        authority: 'author',
        milestoneId: prerequisite.id,
        status: 'hit',
        actualChapterId: seeded.chapter3.id,
      });
      const later = await harness.narrative.saveArcMilestone(randomUUID(), {
        projectId,
        authority: 'author',
        milestoneId: null,
        arcId: arc.id,
        title: '主动信任',
        description: '',
        sortIndex: 2,
        plannedChapterId: seeded.chapter1.id,
        dependencyMilestoneIds: [prerequisite.id],
        dependencyTimelineEventIds: [],
      });
      const dependent = later.characterArcs[0]!.milestones[1]!;
      const view = harness.narrative.list({
        projectId,
        query: '',
        includeResolved: true,
        referenceChapterId: seeded.chapter2.id,
      });
      expect(view.characterArcs[0]!.milestones[1]).toMatchObject({
        attention: 'blocked',
        warnings: expect.arrayContaining([
          'Planned chapter has passed.',
          'Milestone occurs in a later chapter: 获得帮助',
        ]),
      });
      await expect(
        harness.narrative.transitionArcMilestone(randomUUID(), {
          projectId,
          authority: 'author',
          milestoneId: dependent.id,
          status: 'hit',
          actualChapterId: seeded.chapter2.id,
        }),
      ).rejects.toMatchObject({ code: 'NARRATIVE_CONFLICT' });
      const success = await harness.narrative.transitionArcMilestone(randomUUID(), {
        projectId,
        authority: 'author',
        milestoneId: dependent.id,
        status: 'hit',
        actualChapterId: seeded.chapter4.id,
      });
      expect(success.characterArcs[0]!.milestones[1]?.status).toBe('hit');
    } finally {
      await closeContinuityHarness(harness);
    }
  });

  it('recalls overdue unlinked foreshadowing and identifies a future prerequisite and exclusive branch', async () => {
    const harness = await createContinuityHarness();
    try {
      const seeded = await seedContinuity(harness);
      const projectId = seeded.project.projectId;
      const source = {
        projectId,
        authority: 'author' as const,
        foreshadowingId: null,
        description: '',
      };
      const future = await harness.narrative.saveForeshadowing(randomUUID(), {
        ...source,
        title: '见到证人',
        revealFromChapterId: seeded.chapter4.id,
        revealByChapterId: null,
        chapterLinks: [{ chapterId: seeded.chapter4.id, role: 'reveal' }],
        relations: [],
      });
      const prerequisite = future.foreshadowings.find((item) => item.title === '见到证人')!;
      for (const status of ['planted', 'revealed'] as const) {
        await harness.narrative.transitionForeshadowing(randomUUID(), {
          projectId,
          authority: 'author',
          foreshadowingId: prerequisite.id,
          status,
        });
      }
      const alternate = await harness.narrative.saveForeshadowing(randomUUID(), {
        ...source,
        title: '逃离城市',
        revealFromChapterId: null,
        revealByChapterId: null,
        chapterLinks: [],
        relations: [],
      });
      const alternative = alternate.foreshadowings.find((item) => item.title === '逃离城市')!;
      const planned = await harness.narrative.saveForeshadowing(randomUUID(), {
        ...source,
        title: '公布身份',
        revealFromChapterId: seeded.chapter1.id,
        revealByChapterId: seeded.chapter2.id,
        chapterLinks: [],
        relations: [
          { targetForeshadowingId: prerequisite.id, kind: 'depends_on' },
          { targetForeshadowingId: alternative.id, kind: 'mutually_exclusive' },
        ],
      });
      const deferred = planned.foreshadowings.find((item) => item.title === '公布身份')!;
      const rules = await harness.canon.create(randomUUID(), {
        projectId,
        authority: 'author',
        entityType: 'rule',
        name: '城门每晚关闭',
        summary: '无通行证不得在夜间通过',
        aliases: [],
      });
      const rule = rules.entities.find((item) => item.name === '城门每晚关闭')!;
      const constraints = new HardenedConstraintPackageService(harness.workspace);
      const prompt = constraints.build({
        projectId,
        chapterId: seeded.chapter3.id,
        taskType: 'chapter',
        maxSupplementalResults: 0,
      });
      const reminder = prompt.sections.P2.find((source) => source.sourceId === deferred.id);
      expect(JSON.parse(reminder!.content)).toMatchObject({
        authorPlanOnly: true,
        guidance: {
          relationPlan: expect.arrayContaining([
            {
              id: prerequisite.id,
              title: '见到证人',
              kind: 'depends_on',
              confirmedBeforeTarget: false,
              revealEvidence: [seeded.chapter4.id],
            },
            {
              id: alternative.id,
              title: '逃离城市',
              kind: 'mutually_exclusive',
              confirmedBeforeTarget: false,
              revealEvidence: [],
            },
          ]),
          warnings: expect.arrayContaining([
            '已超过计划揭示截止章节，核对是否需要回收或由作者调整计划。',
          ]),
        },
      });
      expect(prompt.sections.P2.find((source) => source.sourceId === rule.id)?.content).toContain(
        '无通行证不得在夜间通过',
      );
      expect(
        harness.narrative
          .list({
            projectId,
            query: '',
            includeResolved: true,
            referenceChapterId: seeded.chapter3.id,
          })
          .foreshadowings.find((item) => item.id === deferred.id)?.status,
      ).toBe('planned');
    } finally {
      await closeContinuityHarness(harness);
    }
  });
});
