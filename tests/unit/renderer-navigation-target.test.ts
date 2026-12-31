import { describe, expect, it } from 'vitest';

import {
  resolveAuthorNavigationTarget,
  searchResultNavigationTarget,
} from '../../apps/desktop/renderer/src/shell/navigation-target.js';

describe('内容精准跳转', () => {
  it.each([
    ['candidate', 'candidates', 'candidateId'],
    ['validation_batch', 'checks', 'validationBatchId'],
    ['state_proposal_batch', 'canon', 'stateProposalBatchId'],
    ['idea_card', 'planning', 'ideaId'],
    ['journal_entry', 'journal', 'journalEntryId'],
    ['candidate_semantic_review', 'candidates', 'candidateReviewRunId'],
  ] as const)('preserves precise task result %s', (resultType, route, filterKey) => {
    const result =
      resultType === 'candidate'
        ? { resultType, resultId: 'result', candidateKind: 'prose' as const }
        : resultType === 'candidate_semantic_review'
          ? { resultType, resultId: 'result', candidateId: 'reviewed-draft' }
          : { resultType, resultId: 'result' };
    expect(
      resolveAuthorNavigationTarget({
        type: 'task-result',
        projectId: 'project-1',
        chapterId: 'chapter-2',
        result,
        generationMode: 'chapter',
      }),
    ).toMatchObject({
      route,
      selection: { chapterId: 'chapter-2' },
      filters: { ['navigation.' + filterKey]: 'result' },
    });
  });
  it('从 Agent 和技能中心进入合稿时保留明确章节', () => {
    expect(
      resolveAuthorNavigationTarget({
        type: 'writing-action',
        projectId: 'project-1',
        chapterId: 'chapter-1',
        generationMode: 'merge',
      }),
    ).toMatchObject({
      route: 'candidates',
      selection: { projectId: 'project-1', chapterId: 'chapter-1' },
      filters: { 'navigation.generationMode': 'merge' },
    });
  });

  it('从创作流程打开指定章节的当前定稿检查，不遗留历史批次', () => {
    expect(
      resolveAuthorNavigationTarget({
        type: 'chapter-checks',
        projectId: 'project-1',
        chapterId: 'chapter-2',
        versionId: 'version-2',
      }),
    ).toMatchObject({
      route: 'checks',
      selection: { projectId: 'project-1', chapterId: 'chapter-2', versionId: 'version-2' },
      filters: { 'navigation.chapterChecksVersionId': 'version-2' },
    });
  });

  it('将正文搜索结果转换为章节与正文块目标', () => {
    const target = searchResultNavigationTarget(
      'project-1',
      {
        sourceType: 'draft',
        targetId: '00000000-0000-4000-8000-000000000010',
        anchorId: '00000000-0000-4000-8000-000000000011',
        chapterId: '00000000-0000-4000-8000-000000000012',
        title: '第一章',
        excerpt: '赵二进入清河。',
        score: 1,
      },
      '赵二',
    );

    expect(target).toEqual({
      type: 'draft-block',
      projectId: 'project-1',
      chapterId: '00000000-0000-4000-8000-000000000012',
      logicalBlockId: '00000000-0000-4000-8000-000000000011',
      query: '赵二',
    });
    expect(resolveAuthorNavigationTarget(target!)).toMatchObject({
      route: 'writing',
      selection: {
        chapterId: '00000000-0000-4000-8000-000000000012',
        logicalBlockId: '00000000-0000-4000-8000-000000000011',
      },
      filters: { 'navigation.query': '赵二' },
    });
  });

  it('将历史版本和人物设定结果送到对应工作台', () => {
    const versionTarget = searchResultNavigationTarget(
      'project-1',
      {
        sourceType: 'version',
        targetId: '00000000-0000-4000-8000-000000000020',
        anchorId: '00000000-0000-4000-8000-000000000022',
        chapterId: '00000000-0000-4000-8000-000000000021',
        title: '第一章定稿',
        excerpt: '清河旧事。',
        score: 1,
      },
      '清河',
    );
    expect(resolveAuthorNavigationTarget(versionTarget!)).toMatchObject({
      route: 'versions',
      selection: {
        chapterId: '00000000-0000-4000-8000-000000000021',
        versionId: '00000000-0000-4000-8000-000000000020',
        logicalBlockId: '00000000-0000-4000-8000-000000000022',
      },
    });

    const entityTarget = searchResultNavigationTarget(
      'project-1',
      {
        sourceType: 'entity',
        targetId: '00000000-0000-4000-8000-000000000030',
        anchorId: null,
        chapterId: null,
        title: '赵二',
        excerpt: '人物设定。',
        score: 1,
      },
      '赵二',
    );
    expect(resolveAuthorNavigationTarget(entityTarget!)).toMatchObject({
      route: 'canon',
      selection: { entityId: '00000000-0000-4000-8000-000000000030' },
    });
  });

  it('检查问题有定稿版本时进入历史版本，没有版本时进入当前稿', () => {
    const historical = resolveAuthorNavigationTarget({
      type: 'validation-issue',
      projectId: 'project-1',
      issueId: 'issue-1',
      chapterId: '00000000-0000-4000-8000-000000000041',
      versionId: '00000000-0000-4000-8000-000000000042',
      logicalBlockId: '00000000-0000-4000-8000-000000000043',
    });
    expect(historical).toMatchObject({
      route: 'versions',
      selection: {
        issueId: 'issue-1',
        chapterId: '00000000-0000-4000-8000-000000000041',
        versionId: '00000000-0000-4000-8000-000000000042',
        logicalBlockId: '00000000-0000-4000-8000-000000000043',
      },
    });

    const current = resolveAuthorNavigationTarget({
      type: 'validation-issue',
      projectId: 'project-1',
      issueId: 'issue-2',
      chapterId: '00000000-0000-4000-8000-000000000041',
      versionId: null,
      logicalBlockId: '00000000-0000-4000-8000-000000000044',
    });
    expect(current).toMatchObject({
      route: 'writing',
      selection: {
        issueId: 'issue-2',
        versionId: null,
        logicalBlockId: '00000000-0000-4000-8000-000000000044',
      },
    });
  });

  it('写作待办优先定位正文，无章节时返回作品检查', () => {
    const anchored = resolveAuthorNavigationTarget({
      type: 'story-todo',
      projectId: 'project-1',
      todoId: 'todo-1',
      chapterId: 'chapter-1',
      sceneBeatId: 'beat-1',
      logicalBlockId: 'block-1',
    });
    expect(anchored).toMatchObject({
      route: 'writing',
      selection: {
        chapterId: 'chapter-1',
        sceneBeatId: 'beat-1',
        logicalBlockId: 'block-1',
      },
      filters: { 'navigation.todoId': 'todo-1' },
    });

    const unanchored = resolveAuthorNavigationTarget({
      type: 'story-todo',
      projectId: 'project-1',
      todoId: 'todo-2',
      chapterId: null,
      sceneBeatId: null,
      logicalBlockId: null,
    });
    expect(unanchored).toMatchObject({
      route: 'checks',
      filters: { 'navigation.todoId': 'todo-2' },
    });
  });

  it('伏笔和场景节拍进入对应管理位置', () => {
    const foreshadowing = resolveAuthorNavigationTarget({
      type: 'foreshadowing',
      projectId: 'project-1',
      foreshadowingId: 'foreshadowing-1',
      chapterId: 'chapter-1',
      query: '旧印',
    });
    expect(foreshadowing).toMatchObject({
      route: 'canon',
      selection: { chapterId: 'chapter-1' },
      filters: {
        'navigation.query': '旧印',
        'navigation.foreshadowingId': 'foreshadowing-1',
      },
    });

    const beat = resolveAuthorNavigationTarget({
      type: 'scene-beat',
      projectId: 'project-1',
      sceneBeatId: 'beat-1',
      chapterId: 'chapter-1',
    });
    expect(beat).toMatchObject({
      route: 'planning',
      selection: { chapterId: 'chapter-1', sceneBeatId: 'beat-1' },
      filters: { 'navigation.sceneBeatId': 'beat-1' },
    });
  });

  it('缺少章节的正文或历史版本结果不会错误跳转', () => {
    expect(
      searchResultNavigationTarget(
        'project-1',
        {
          sourceType: 'draft',
          targetId: '00000000-0000-4000-8000-000000000040',
          anchorId: null,
          chapterId: null,
          title: '失效结果',
          excerpt: '',
          score: null,
        },
        '失效',
      ),
    ).toBeNull();
  });
});
