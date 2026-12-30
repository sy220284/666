import type { TaskSnapshot } from '@worldforge/contracts';
import { describe, expect, it } from 'vitest';
import {
  createHomeReferenceOverview,
  filterHomeProjects,
  HOME_PROJECT_FILTERS,
  homeProjectCoverSource,
  type RecentProjectCard,
} from '../../apps/desktop/renderer/src/shell/home-dashboard-model.js';

const projects: readonly RecentProjectCard[] = [
  {
    projectId: 'novel',
    displayName: '远行',
    workspacePath: '/local/novel',
    lastOpenedAt: '2026-12-30T00:00:00Z',
    missing: false,
    primaryIntent: 'open',
  },
  {
    projectId: 'world',
    displayName: '山海',
    workspacePath: '/local/world',
    lastOpenedAt: '2026-12-29T00:00:00Z',
    missing: false,
    primaryIntent: 'open',
  },
  {
    projectId: 'unknown',
    displayName: '小说标题也不是分类依据',
    workspacePath: '/local/unknown',
    lastOpenedAt: '2026-12-28T00:00:00Z',
    missing: true,
    primaryIntent: 'relocate',
  },
];
const task = (id: string, status: TaskSnapshot['status'], lastSequence = 1): TaskSnapshot => ({
  taskId: id,
  taskType: 'chapter',
  status,
  stage: status === 'queued' ? 'queued' : 'completed',
  lastSequence,
  startedAt: '2026-12-30T00:00:00Z',
  elapsedMs: 20,
});

describe('参考首页真实信息模型', () => {
  it('保留原图的五个类型筛选名', () => {
    expect(HOME_PROJECT_FILTERS.map((filter) => filter.label)).toEqual([
      '全部',
      '小说',
      '剧本',
      '世界观',
      '设定集',
    ]);
  });
  it('未分类作品只进入全部，不根据作品名称猜分类', () => {
    expect(filterHomeProjects(projects, 'all')).toBe(projects);
    expect(filterHomeProjects(projects, 'novel')).toEqual([]);
    expect(
      filterHomeProjects(projects, 'novel', { novel: 'novel', world: 'world' }).map(
        (project) => project.projectId,
      ),
    ).toEqual(['novel']);
    expect(
      filterHomeProjects(projects, 'world', { world: 'world' }).map((project) => project.projectId),
    ).toEqual(['world']);
  });
  it('未知统计保持未知，不把最近记录数伪装成产出或质量', () => {
    expect(createHomeReferenceOverview(undefined, -2)).toEqual({
      running: 0,
      pending: null,
      weeklyOutputs: null,
    });
    expect(createHomeReferenceOverview([], 9)).toEqual({
      running: 0,
      pending: 0,
      weeklyOutputs: null,
    });
  });
  it('只统计最新任务快照，区分运行、待处理和完成状态', () => {
    expect(
      createHomeReferenceOverview(
        [
          task('a', 'running'),
          task('a', 'succeeded', 2),
          task('b', 'running'),
          task('c', 'queued'),
          task('d', 'failed'),
          task('e', 'cancelled'),
        ],
        20,
      ),
    ).toEqual({ running: 1, pending: 2, weeklyOutputs: null });
  });
  it('过期快照不覆盖新快照，建议稿生成不能算作者成稿', () => {
    expect(
      createHomeReferenceOverview(
        [
          {
            ...task('a', 'succeeded', 2),
            resultRefs: [
              { resultType: 'candidate', resultId: 'saved-candidate', candidateKind: 'prose' },
            ],
          },
          task('a', 'running', 1),
        ],
        0,
      ),
    ).toEqual({ running: 0, pending: 0, weeklyOutputs: null });
  });
});

describe('项目封面稳定性', () => {
  it('小说、世界观和设定集采用不同装饰封面，避免参考首页出现三张相同图', () => {
    expect(homeProjectCoverSource('a', 'novel')).toBe('./assets/reference-cover-1.webp');
    expect(homeProjectCoverSource('a', 'world')).toBe('./assets/reference-cover-2.webp');
    expect(homeProjectCoverSource('a', 'setting')).toBe('./assets/reference-cover-3.webp');
    expect(homeProjectCoverSource('b', 'novel')).toBe(homeProjectCoverSource('a', 'novel'));
  });
  it('作品排序和筛选变化不会更换其装饰图', () => {
    const original = projects.map((project) => [
      project.projectId,
      homeProjectCoverSource(project.projectId),
    ]);
    const reordered = [...projects]
      .reverse()
      .map((project) => [project.projectId, homeProjectCoverSource(project.projectId)])
      .reverse();
    expect(reordered).toEqual(original);
    for (const [, source] of original)
      expect(source).toMatch(/^\.\/assets\/reference-cover-[123]\.webp$/);
  });
});
