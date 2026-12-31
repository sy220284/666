import { describe, expect, it, vi } from 'vitest';

import {
  buildWorkflowProgress,
  loadWorkflowProgress,
  type WorkflowProgressFacts,
} from '../../apps/desktop/renderer/src/features/reference-skills/reference-workflow-progress-model.js';

const selected = ['inspiration', 'planning', 'writing', 'review', 'delivery'] as const;
const chapter = { id: 'chapter-a', title: '渡口', activeDraftId: 'draft-a' };
const version = {
  versionId: 'version-a',
  projectId: 'project-a',
  chapterId: 'chapter-a',
  title: '第一稿',
  createdAt: '2026-12-31T00:00:00Z',
};
function facts(): WorkflowProgressFacts {
  return {
    projectId: 'project-a',
    chapter,
    brief: {
      concept: '渡口重逢',
      readingPromise: '',
      protagonistGoal: '',
      coreConflict: '',
      endingIntent: '',
    },
    plotNodes: [{ id: 'plot-a', title: '重逢' }],
    finalVersionId: version.versionId,
    candidates: [],
    versions: [version],
    validation: { batches: [], issues: [] },
  };
}

describe('自定义流程按真实产物推进', () => {
  it('已有当前稿和定稿时，下一步是检查而不是重新生成', () => {
    const result = buildWorkflowProgress(facts(), selected);
    expect(result.next?.stageId).toBe('review');
    expect(result.stages.find((stage) => stage.id === 'writing')?.detail).toContain('已有当前稿');
    expect(result.stages.find((stage) => stage.id === 'delivery')?.detail).toContain(
      '1 个可选版本',
    );
    expect(JSON.stringify(result)).not.toContain('已导出');
  });

  it('待审建议稿优先于后续检查，精确打开同章产物而不自动采用', () => {
    const result = buildWorkflowProgress(
      {
        ...facts(),
        candidates: [
          {
            candidateId: 'candidate-a',
            projectId: 'project-a',
            chapterId: 'chapter-a',
            candidateType: 'full',
            title: '渡口初稿',
            status: 'pending',
            completeness: 'partial',
          },
        ],
      },
      selected,
    );
    expect(result.next?.stageId).toBe('writing');
    expect(result.next?.target).toMatchObject({
      type: 'task-result',
      chapterId: 'chapter-a',
      result: { resultType: 'candidate', resultId: 'candidate-a' },
    });
    expect(result.next?.label).toBe('审阅建议稿');
  });

  it('旧版本检查通过不能替当前定稿完成复盘', () => {
    const base = facts();
    const result = buildWorkflowProgress(
      {
        ...base,
        validation: {
          batches: [
            {
              batchId: 'batch-old',
              projectId: 'project-a',
              chapterId: 'chapter-a',
              sourceVersionId: 'version-old',
              anchorFreshness: 'current',
              semanticFreshness: 'current',
              createdAt: '2026-12-31T01:00:00Z',
            },
          ],
          issues: [],
        },
      },
      selected,
    );
    expect(result.next?.stageId).toBe('review');
    expect(result.stages.find((stage) => stage.id === 'review')?.detail).toBe('当前定稿待检查');
  });

  it('当前定稿检查通过后只建议作者选择导出，不声称已经交付', () => {
    const result = buildWorkflowProgress(
      {
        ...facts(),
        validation: {
          batches: [
            {
              batchId: 'batch-a',
              projectId: 'project-a',
              chapterId: 'chapter-a',
              sourceVersionId: 'version-a',
              anchorFreshness: 'current',
              semanticFreshness: 'current',
              createdAt: '2026-12-31T01:00:00Z',
            },
          ],
          issues: [],
        },
      },
      selected,
    );
    expect(result.next).toMatchObject({ stageId: 'delivery', label: '选择版本导出' });
    expect(result.stages.find((stage) => stage.id === 'review')?.detail).toBe('当前定稿已检查');
  });

  it('关闭选用步骤不参与下一步建议，缺失来源不会伪装为零或已完成', () => {
    const result = buildWorkflowProgress(
      { ...facts(), brief: null, plotNodes: null, validation: null },
      ['review', 'delivery'],
    );
    expect(result.stages.map((stage) => stage.id)).toEqual(['review', 'delivery']);
    expect(result.stages[0]?.state).toBe('unknown');
    expect(result.next).toBeNull();
  });

  it('跨作品/跨章节记录不污染当前流程', () => {
    const result = buildWorkflowProgress(
      {
        ...facts(),
        finalVersionId: null,
        versions: [{ ...version, chapterId: 'chapter-b' }],
        candidates: [
          {
            candidateId: 'other',
            projectId: 'project-other',
            chapterId: 'chapter-a',
            candidateType: 'full',
            title: '另一作品',
            status: 'pending',
            completeness: 'complete',
          },
        ],
      },
      selected,
    );
    expect(result.next?.label).toBe('确认并定稿');
    expect(JSON.stringify(result)).not.toContain('另一作品');
  });

  it('已删除的指定章节不偷偷替换成第一章，且只读取而不调用生成/写入', async () => {
    const bridge = {
      planning: {
        listStructure: vi.fn(async () => ({
          state: 'success',
          data: { projectId: 'project-a', volumes: [{ chapters: [chapter] }] },
        })),
        getBrief: vi.fn(async () => ({ state: 'success', data: facts().brief })),
        listPlotNodes: vi.fn(async () => ({
          state: 'success',
          data: { nodes: facts().plotNodes },
        })),
      },
      candidate: { list: vi.fn() },
      version: { list: vi.fn() },
      validation: { list: vi.fn() },
    };
    const loaded = await loadWorkflowProgress(bridge, 'project-a', 'deleted');
    expect(loaded.chapter).toBeNull();
    expect(loaded.chapterMissing).toBe(true);
    expect(bridge.candidate.list).not.toHaveBeenCalled();
    expect(bridge.version.list).not.toHaveBeenCalled();
    expect(bridge.validation.list).not.toHaveBeenCalled();
  });
});

describe('流程事实读取边界', () => {
  it('完整作品构思记录中的空 id 和数组不参与文字判定', () => {
    const base = facts();
    const brief = { ...base.brief!, id: null, projectId: 'project-a', required: [], forbidden: [] };
    expect(buildWorkflowProgress({ ...base, brief }, selected).stages[0]?.detail).toBe(
      '已有作品构思',
    );
  });

  it('没有当前稿时先写作，不误称已经有可保存正文', () => {
    const result = buildWorkflowProgress(
      {
        ...facts(),
        chapter: { ...chapter, activeDraftId: null },
        versions: [],
        finalVersionId: null,
      },
      selected,
    );
    expect(result.next).toMatchObject({
      label: '开始写作',
      target: { type: 'draft-block', chapterId: chapter.id },
    });
  });

  it('检查下一步携带实际章号和当前定稿', () => {
    const result = buildWorkflowProgress(facts(), selected);
    expect(result.next?.review).toEqual({ chapterId: chapter.id, versionId: version.versionId });
  });

  it('读取异常或取消只标记未知，不把未读到当作没有记录', async () => {
    const bridge = {
      planning: {
        listStructure: vi.fn(async () => ({
          state: 'success',
          data: { projectId: 'project-a', volumes: [{ chapters: [chapter] }] },
        })),
        getBrief: vi.fn(async () => ({ state: 'cancelled' })),
        listPlotNodes: vi.fn(async () => {
          throw new Error('offline');
        }),
      },
      candidate: { list: vi.fn(async () => ({ state: 'failure' })) },
      version: { list: vi.fn(async () => ({ state: 'stale' })) },
      validation: { list: vi.fn(async () => ({ state: 'failure' })) },
    };
    const loaded = await loadWorkflowProgress(bridge, 'project-a', chapter.id);
    expect(loaded.chapter?.id).toBe(chapter.id);
    expect(loaded.brief).toBeNull();
    expect(loaded.plotNodes).toBeNull();
    expect(buildWorkflowProgress(loaded, selected).next).toBeNull();
    expect(bridge.validation.list).toHaveBeenCalledWith({
      projectId: 'project-a',
      chapterId: chapter.id,
      includeClosed: true,
    });
  });
});

describe('定稿与保存版本的区别', () => {
  it('保存过手动版本但未定稿时，必须由作者确认', () => {
    const result = buildWorkflowProgress({ ...facts(), finalVersionId: null }, selected);
    expect(result.next).toMatchObject({
      label: '确认并定稿',
      target: { type: 'draft-block', chapterId: chapter.id },
    });
    expect(result.next?.review).toBeUndefined();
    expect(result.stages.find((stage) => stage.id === 'review')?.detail).toBe('当前稿待确认定稿');
  });

  it('较新的手动保存版本不能替代作者选中的定稿', () => {
    const result = buildWorkflowProgress(
      {
        ...facts(),
        versions: [
          version,
          {
            ...version,
            versionId: 'new-manual',
            title: '新的手动稿',
            createdAt: '2026-12-31T02:00:00Z',
          },
        ],
      },
      selected,
    );
    expect(result.next?.review).toEqual({ chapterId: chapter.id, versionId: version.versionId });
  });

  it('定稿指向不可用版本时关闭下一步，不自动改指最新稿', () => {
    const result = buildWorkflowProgress(
      { ...facts(), finalVersionId: 'deleted-version' },
      selected,
    );
    expect(result.next).toBeNull();
    expect(result.stages.find((stage) => stage.id === 'review')?.state).toBe('unknown');
  });

  it('当前定稿的过期检查不能充当本次检查记录', () => {
    const result = buildWorkflowProgress(
      {
        ...facts(),
        validation: {
          batches: [
            {
              batchId: 'old-batch',
              projectId: 'project-a',
              chapterId: chapter.id,
              sourceVersionId: version.versionId,
              anchorFreshness: 'current',
              semanticFreshness: 'stale',
              createdAt: '2026-12-31T02:00:00Z',
            },
          ],
          issues: [],
        },
      },
      selected,
    );
    expect(result.next?.label).toBe('检查当前定稿');
  });
});

it('未解决的当前定稿问题保留处理入口，不提前跳到导出', () => {
  const result = buildWorkflowProgress(
    {
      ...facts(),
      validation: {
        batches: [
          {
            batchId: 'batch-a',
            projectId: 'project-a',
            chapterId: chapter.id,
            sourceVersionId: version.versionId,
            anchorFreshness: 'current',
            semanticFreshness: 'current',
            createdAt: '2026-12-31T02:00:00Z',
          },
        ],
        issues: [
          {
            issueId: 'issue-a',
            batchId: 'batch-a',
            projectId: 'project-a',
            status: 'open',
            anchor: { chapterId: chapter.id, versionId: version.versionId },
          },
        ],
      },
    },
    selected,
  );
  expect(result.next).toMatchObject({
    label: '处理检查问题',
    review: { chapterId: chapter.id, versionId: version.versionId },
  });
  expect(result.stages.find((stage) => stage.id === 'review')?.detail).toBe('1 个问题待处理');
});

it('骨架建议稿保留类型交给现有审阅通路', () => {
  const result = buildWorkflowProgress(
    {
      ...facts(),
      candidates: [
        {
          candidateId: 'skeleton-a',
          projectId: 'project-a',
          chapterId: chapter.id,
          candidateType: 'skeleton',
          title: '回眸骨架',
          status: 'pending',
          completeness: 'complete',
        },
      ],
    },
    selected,
  );
  expect(result.next?.target).toMatchObject({
    type: 'task-result',
    result: { resultId: 'skeleton-a', candidateKind: 'skeleton' },
  });
});
