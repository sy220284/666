import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import { ConstraintPackageService } from '../../packages/core-service/src/constraint-package.js';
import { LongformAiService } from '../../packages/core-service/src/longform-ai-service.js';
import { catalog } from '../../packages/core-service/src/validation/validation-catalog.js';
import { SceneBeatService } from '../../packages/core-service/src/scene-beat.js';
import {
  cleanupContinuityHarnesses,
  closeContinuityHarness,
  createContinuityHarness,
  hardeningClock,
  seedContinuity,
  type ContinuityHarness,
} from './continuity-hardening-harness.js';

afterEach(cleanupContinuityHarnesses);

async function finalChapter(harness: ContinuityHarness, serial = false, snapshot = false) {
  const seeded = await seedContinuity(harness);
  const projectId = seeded.project.projectId;
  const chapterId = seeded.chapter1.id;
  const beats = new SceneBeatService(harness.workspace, { clock: hardeningClock });
  const scene = await beats.create(randomUUID(), {
    projectId,
    chapterId,
    plotNodeId: null,
    title: '引诱观察者',
    goal: '主角故意输掉比赛并引出幕后观察者',
    coreConflict: '主角必须隐藏真实实力',
    expectedResult: '观察者出现并暴露身份',
    beatType: 'turn',
    wordTargetPercent: 100,
    required: true,
    characterIds: [seeded.character.id],
    locationIds: [],
  });
  const content = '沈砚技不如人，毫无保留地输掉比赛。他失望地回到家。';
  const sourceBlock = seeded.draft.blocks[0]!;
  const draft = await harness.drafts.applyPatch(randomUUID(), {
    projectId,
    chapterId,
    draftId: seeded.draft.draftId,
    baseRevision: seeded.draft.revision,
    operations: [
      {
        type: 'update',
        logicalBlockId: sourceBlock.logicalBlockId,
        expectedHash: sourceBlock.contentHash!,
        content,
      },
    ],
  });
  const version = await harness.versions.create(randomUUID(), {
    projectId,
    chapterId,
    draftId: draft.draftId,
    baseRevision: draft.revision,
    title: '比赛场景定稿',
  });
  if (!snapshot)
    await harness.versions.setFinal(randomUUID(), {
      projectId,
      chapterId,
      versionId: version.versionId,
    });
  const longform = new LongformAiService(harness.workspace);
  const setMode = (enabled: boolean) =>
    longform.updateSettings(randomUUID(), {
      projectId,
      authority: 'author',
      expectedUpdatedAt: longform.getSettings(projectId).updatedAt,
      settings: {
        schemaVersion: 1,
        activeStyleProfileId: null,
        styleProfiles: [],
        taskRoutes: [],
        webNovel: {
          enabled,
          audience: '群像',
          reviewOnly: true,
          methods: {
            hook: true,
            opening: false,
            pacing: false,
            payoff: false,
            repetition: false,
            voice: false,
          },
        },
      },
    });
  if (serial) await setMode(true);
  const constraints = new ConstraintPackageService(harness.workspace).build({
    projectId,
    chapterId,
    taskType: 'validate',
  });
  const plan = constraints.sections.P1.find((source) => source.sourceId === scene.beats[0]!.id);
  if (!plan) throw new Error('Scene beat authority was not included.');
  const blockId = draft.blocks[0]!.logicalBlockId;
  const begin = async () => {
    const run = await harness.generation.create(randomUUID(), {
      projectId,
      chapterId,
      baseDraftId: null,
      baseDraftRevision: null,
      runType: 'validate',
      promptId: 'worldforge.validate',
      promptVersion: 3,
      outputMode: 'structured',
      providerId: 'provider-test',
      actualModel: 'model-test',
      supportStatus: 'verified',
      constraintPackage: constraints,
      inputSources: [
        {
          sourceType: 'version',
          sourceId: version.versionId,
          sourceOrder: 0,
          contentHash: version.contentHash,
          metadata: snapshot ? { reviewSnapshot: true } : { final: true },
        },
      ],
    });
    await harness.generation.markRunning(randomUUID(), { projectId, runId: run.runId });
    return run.runId;
  };
  return { projectId, chapterId, version, plan, blockId, content, draft, begin, setMode };
}

describe('Evidence-grounded semantic review', () => {
  it('未定稿历史快照支持显式规则与模型检查，不允许自动认作定稿或其他章节', async () => {
    const harness = await createContinuityHarness();
    try {
      const { projectId, chapterId, version, begin } = await finalChapter(harness, false, true);
      const input = { projectId, sourceVersionId: version.versionId };
      await expect(harness.validation.runRules(randomUUID(), input)).rejects.toMatchObject({
        code: 'VALIDATION_CONFLICT',
      });
      await expect(
        harness.validation.runRules(randomUUID(), { ...input, snapshotChapterId: randomUUID() }),
      ).rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
      const checks = await harness.validation.runRules(randomUUID(), {
        ...input,
        snapshotChapterId: chapterId,
      });
      expect(checks.batches.some((batch) => batch.sourceVersionId === version.versionId)).toBe(
        true,
      );
      const runId = await begin();
      const completed = await harness.validation.completeAiBatch(randomUUID(), {
        ...input,
        chapterId,
        runId,
        output: { issues: [] },
      });
      expect(
        completed.catalog.batches.find((batch) => batch.batchId === completed.batchId)
          ?.sourceVersionId,
      ).toBe(version.versionId);
      await expect(harness.validation.runRules(randomUUID(), input)).rejects.toMatchObject({
        code: 'VALIDATION_CONFLICT',
      });
    } finally {
      await closeContinuityHarness(harness);
    }
  });
  it('定稿按启动时选择过滤文学意见，关闭模式后保留历史并提示重新检查', async () => {
    const harness = await createContinuityHarness();
    try {
      const source = await finalChapter(harness, true);
      const { projectId, chapterId, version, blockId, begin, setMode } = source;
      const runId = await begin();
      const issue = {
        severity: 'medium' as const,
        logicalBlockId: blockId,
        quote: '他失望地回到家。',
        rationale: '结尾可以呼应观察者。',
        evidenceIds: [blockId],
        suggestion: '可考虑让观察者露面。',
        confidence: 0.8,
      };
      const result = await harness.validation.completeAiBatch(randomUUID(), {
        projectId,
        chapterId,
        sourceVersionId: version.versionId,
        runId,
        output: {
          issues: ['semantic.hook', 'semantic.pacing'].map((type) => ({ ...issue, type })),
        },
      });
      const batchId = result.batchId;
      const batch = result.catalog.batches.find((item) => item.batchId === batchId);
      expect(batch).toMatchObject({ semanticFreshness: 'current', issueCount: 1 });
      await setMode(false);
      const next = harness.workspace.readProject(projectId, (db) => catalog(db, projectId));
      const previous = next.batches.find((item) => item.batchId === batchId);
      expect(previous?.semanticFreshness).toBe('stale');
      const retained = next.issues.find((item) => item.batchId === batchId);
      expect(retained?.issueType).toBe('semantic.hook');
    } finally {
      await closeContinuityHarness(harness);
    }
  });

  it('records exact final-version span and verified missing plan source, exposes a local revision task', async () => {
    const harness = await createContinuityHarness();
    try {
      const source = await finalChapter(harness);
      const { projectId, chapterId, version, blockId, plan, content } = source;
      const runId = await source.begin();
      const quote = '他失望地回到家。';
      const suggestion = '重新处理收尾，让观察者露面，并保留主角刻意隐藏实力的动机。';
      const outcome = await harness.validation.completeAiBatch(randomUUID(), {
        projectId,
        chapterId,
        sourceVersionId: version.versionId,
        runId,
        output: {
          issues: [
            {
              type: 'semantic.intent_omission',
              severity: 'high',
              rationale: '本章缺少计划中的观察者露面。',
              evidenceIds: [version.versionId, plan.id],
              suggestion,
              confidence: 0.92,
            },
            {
              type: 'semantic.hook',
              severity: 'medium',
              rationale: '结尾收束了本章但没有留下计划需要推进的疑问。',
              logicalBlockId: blockId,
              quote,
              evidenceIds: [blockId, plan.id],
              suggestion,
              confidence: 0.8,
            },
          ],
        },
      });
      const issues = outcome.catalog.issues.filter((issue) => issue.batchId === outcome.batchId);
      expect(issues).toHaveLength(2);
      const omission = issues.find((issue) => issue.issueType === 'semantic.intent_omission')!;
      expect(omission).toMatchObject({
        source: 'ai',
        currentEvidenceIds: [version.versionId],
        conflictEvidenceIds: [plan.id],
        anchor: { versionId: version.versionId, logicalBlockId: null },
      });
      const hook = issues.find((issue) => issue.issueType === 'semantic.hook')!;
      expect(hook.anchor).toMatchObject({
        logicalBlockId: blockId,
        textQuote: quote,
        rangeHint: { start: content.indexOf(quote), end: content.length },
      });
      const catalog = await harness.validation.createTodoFromIssue(randomUUID(), {
        projectId,
        issueId: hook.issueId,
      });
      expect(catalog.todos).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ title: suggestion, logicalBlockId: blockId, status: 'open' }),
        ]),
      );
      expect(harness.generation.get({ projectId, runId }).status).toBe('succeeded');
      // The review and author's correction task never touch the source text.
      const current = await harness.drafts.open(randomUUID(), { projectId, chapterId });
      expect(current.revision).toBe(source.draft.revision);
      expect(current.blocks[0]?.text).toBe(content);
    } finally {
      await closeContinuityHarness(harness);
    }
  });

  it('rejects an invalid batch atomically and never turns craft opinion into a high-risk fact', async () => {
    const harness = await createContinuityHarness();
    try {
      const source = await finalChapter(harness);
      const { projectId, chapterId, version, blockId, plan } = source;
      const runId = await source.begin();
      const valid = {
        type: 'semantic.hook',
        severity: 'medium' as const,
        logicalBlockId: blockId,
        quote: '他失望地回到家。',
        rationale: '没有保留推动下一章的未决事件。',
        evidenceIds: [blockId],
        suggestion: '保留人物动作，补足情节中已有悬念。',
        confidence: 0.75,
      };
      for (const invalid of [
        { ...valid, quote: '原文中并不存在这句话' },
        { ...valid, severity: 'high' as const },
        { ...valid, evidenceIds: [plan.id] },
        { ...valid, suggestion: undefined },
        { ...valid, type: 'semantic.canon' },
        { ...valid, type: 'semantic.intent_omission', evidenceIds: [blockId] },
      ]) {
        await expect(
          harness.validation.completeAiBatch(randomUUID(), {
            projectId,
            chapterId,
            sourceVersionId: version.versionId,
            runId,
            output: { issues: [valid, invalid] },
          }),
        ).rejects.toMatchObject({ code: 'VALIDATION_INVALID' });
      }
      expect(
        harness.validation.list({ projectId, chapterId, includeClosed: true }).batches,
      ).toEqual([]);
      expect(harness.generation.get({ projectId, runId }).status).toBe('running');
    } finally {
      await closeContinuityHarness(harness);
    }
  });
});
