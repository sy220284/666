import { describe, expect, it } from 'vitest';
import { ChapterWorkflowRecordSchema, GenerationStartInputSchema } from '@worldforge/contracts';

describe('章节生成并复审的授权范围', () => {
  it('限制每轮返修次数、调用序号和真实连接', () => {
    const record = {
      workflowId: '7b42d29f-51f0-4e46-8cee-02ec3bc45243',
      maxRepairRounds: 1,
      requestIndex: 1,
      phase: 'chapter',
      sourceCandidateId: null,
      reviewRunId: null,
      providerBinding: {
        protocol: 'openai_compatible',
        baseUrl: 'https://api.example.com/v1',
        model: 'writer',
        chatgptPlan: false,
        updatedAt: '2026-12-30T00:00:00.000Z',
      },
    };
    expect(ChapterWorkflowRecordSchema.parse(record)).toEqual(record);
    const input = {
      projectId: record.workflowId,
      chapterId: 'ccf82de8-a116-4434-8986-c47484e2b8ac',
      baseDraftId: '81c16299-231f-4fa0-a078-cb74d5a900aa',
      baseDraftRevision: 1,
      providerId: 'writer',
      intent: {
        runType: 'chapter',
        source: { sourceType: 'direct_chapter_goal', chapterGoal: '故意示弱' },
        targetCharacters: 200,
        targetLanguage: 'zh-CN',
        styleInstructions: [],
      },
      chapterWorkflow: record,
    };
    expect(GenerationStartInputSchema.safeParse(input).success).toBe(true);
    const historical = structuredClone(record);
    Reflect.deleteProperty(historical.providerBinding, 'updatedAt');
    expect(ChapterWorkflowRecordSchema.safeParse(historical).success).toBe(true);
    expect(
      GenerationStartInputSchema.safeParse({ ...input, chapterWorkflow: historical }).success,
    ).toBe(false);

    expect(ChapterWorkflowRecordSchema.safeParse({ ...record, maxRepairRounds: 3 }).success).toBe(
      false,
    );
    expect(ChapterWorkflowRecordSchema.safeParse({ ...record, requestIndex: 5 }).success).toBe(
      false,
    );
    expect(ChapterWorkflowRecordSchema.safeParse({ ...record, phase: 'repair' }).success).toBe(
      false,
    );
  });
});
