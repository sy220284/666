import type { ProjectWorkspaceSummary, RecentProject } from '@worldforge/contracts';
import { describe, expect, it } from 'vitest';

import {
  buildReferenceProjects,
  filterReferenceProjects,
} from '../../apps/desktop/renderer/src/features/reference-projects/reference-projects-model.js';

const active: ProjectWorkspaceSummary = {
  projectId: '11111111-1111-4111-8111-111111111111',
  name: '雾港纪事',
  channel: '悬疑',
  workspacePath: '/works/fog-harbor',
  schemaVersion: 1,
  databaseMode: 'read-write',
  compatibility: 'current',
  readOnlyReason: null,
  createdAt: '2026-12-30T08:00:00.000Z',
};
const recent: RecentProject[] = [
  {
    projectId: active.projectId,
    displayName: '旧名称',
    workspacePath: '/works/old-path',
    lastOpenedAt: '2026-12-30T09:00:00.000Z',
    missingSince: null,
  },
  {
    projectId: '22222222-2222-4222-8222-222222222222',
    displayName: '桃花剧本',
    workspacePath: '/works/script',
    lastOpenedAt: '2026-12-30T10:00:00.000Z',
    missingSince: '2026-12-30T10:01:00.000Z',
  },
];

describe('创作项目的真实数据与分类', () => {
  it('使用当前作品的真实名称和路径，不重复添加最近记录', () => {
    const rows = buildReferenceProjects(active, recent, []);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      projectId: active.projectId,
      name: '雾港纪事',
      workspacePath: '/works/fog-harbor',
      active: true,
      status: '打开中',
      category: null,
    });
    expect(rows[1]).toMatchObject({ missing: true, status: '路径丢失' });
  });

  it('不根据题材、名称或卡片次序猜测分类', () => {
    const rows = buildReferenceProjects(active, recent, []);
    expect(rows.map((row) => row.category)).toEqual([null, null]);
    expect(filterReferenceProjects(rows, 'script', '')).toEqual([]);
    expect(filterReferenceProjects(rows, 'all', '')).toHaveLength(2);
  });

  it('只按已保存的项目ID分类，清空类别后仅在全部中显示', () => {
    const rows = buildReferenceProjects(active, recent, [
      { projectId: active.projectId, category: 'novel' },
      { projectId: recent[1]!.projectId, category: 'script' },
    ]);
    expect(filterReferenceProjects(rows, 'novel', '')[0]?.projectId).toBe(active.projectId);
    expect(filterReferenceProjects(rows, 'script', '')[0]?.projectId).toBe(recent[1]!.projectId);
    const cleared = buildReferenceProjects(active, recent, [
      { projectId: active.projectId, category: null },
    ]);
    expect(filterReferenceProjects(cleared, 'novel', '')).toEqual([]);
  });

  it('支持按作品名和目录搜索，筛选与搜索同时生效', () => {
    const rows = buildReferenceProjects(active, recent, [
      { projectId: active.projectId, category: 'world' },
    ]);
    expect(filterReferenceProjects(rows, 'all', '  FOG-HARBOR  ')).toHaveLength(1);
    expect(filterReferenceProjects(rows, 'world', '雾港')).toHaveLength(1);
    expect(filterReferenceProjects(rows, 'script', '雾港')).toEqual([]);
    expect(filterReferenceProjects(rows, 'all', '不存在')).toEqual([]);
  });

  it('最近记录未登记时仍显示当前作品，不伪造最近打开时间', () => {
    const rows = buildReferenceProjects(active, [], []);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lastOpenedAt: null, active: true, missing: false });
  });

  it('保持只读状态，非当前作品按真实最近打开时间排序', () => {
    const rows = buildReferenceProjects({ ...active, databaseMode: 'read-only' }, recent, []);
    expect(rows[0]?.status).toBe('只读');
    const closed = buildReferenceProjects(null, recent, []);
    expect(closed.map((row) => row.projectId)).toEqual([recent[1]!.projectId, active.projectId]);
  });

  it('封面依据项目ID稳定分配，不因筛选或最近时间重排变化', () => {
    const first = buildReferenceProjects(null, recent, []);
    const reversed = buildReferenceProjects(null, [...recent].reverse(), []);
    expect(first.map((row) => [row.projectId, row.cover])).toEqual(
      reversed.map((row) => [row.projectId, row.cover]),
    );
    expect(first.every((row) => row.cover >= 1 && row.cover <= 3)).toBe(true);
  });

  it('空记录不生成示例作品或虚构进度', () => {
    expect(buildReferenceProjects(null, [], [])).toEqual([]);
  });
});
