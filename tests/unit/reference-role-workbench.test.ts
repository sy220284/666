import type { ProjectWorkspaceSummary } from '@worldforge/contracts';
import { describe, expect, it } from 'vitest';

import { buildReferenceAgentRoles } from '../../apps/desktop/renderer/src/features/reference-agent/reference-agent-model.js';
import type { ReferenceTaskRecord } from '../../apps/desktop/renderer/src/features/reference-agent/reference-task-model.js';
import { deriveCapabilityMatrix } from '../../apps/desktop/renderer/src/runtime/capability-matrix.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const project: ProjectWorkspaceSummary = contractInput({
  projectId: 'project-a',
  databaseMode: 'read-write',
});
const input = {
  project,
  providers: [],
  tasks: [],
  aiReadiness: { status: 'not-configured' as const, providerId: null, message: '' },
  capabilities: deriveCapabilityMatrix({
    hydrated: true,
    coreStatus: contractInput({ status: 'healthy' }),
    project,
    providerCount: 0,
    verifiedProviderCount: 0,
  }),
};
function record(taskId: string, changes: Partial<ReferenceTaskRecord> = {}): ReferenceTaskRecord {
  return {
    taskId,
    taskType: 'chapter',
    projectId: project.projectId,
    runId: `run-${taskId}`,
    chapterId: 'chapter-a',
    label: '正文建议稿',
    status: 'succeeded',
    statusLabel: '已完成',
    stageLabel: '已完成',
    startedAt: '2026-12-31T08:00:00.000Z',
    elapsedMs: 1000,
    errorCode: null,
    errorLabel: null,
    receivedChars: null,
    resultCount: 1,
    partialAvailable: false,
    cancellable: false,
    model: 'writer',
    target: {
      projectId: project.projectId,
      chapterId: 'chapter-a',
      taskId,
      runId: `run-${taskId}`,
      promptId: 'chapter',
      resultRefs: [
        { resultType: 'candidate', resultId: `candidate-${taskId}`, candidateKind: 'prose' },
      ],
      route: 'candidates',
      generationMode: 'chapter',
    },
    ...changes,
  };
}

describe('角色工作区的实际任务与交付', () => {
  it('同时展示当前执行及最近交付，并保持精确结果归属', () => {
    const current = record('current', {
      status: 'running',
      stageLabel: '接收内容',
      statusLabel: '进行中',
      startedAt: '2026-12-31T09:00:00.000Z',
      resultCount: 0,
    });
    const latest = record('latest');
    const roles = buildReferenceAgentRoles({
      ...input,
      records: [record('older', { startedAt: '2026-12-30T08:00:00.000Z' }), current, latest],
    });
    expect(roles.find((role) => role.id === 'writer')).toMatchObject({
      currentTask: current,
      latestTask: latest,
      activeCount: 1,
      status: 'running',
    });
    expect(
      roles.find((role) => role.id === 'writer')?.latestTask?.target?.resultRefs[0]?.resultId,
    ).toBe('candidate-latest');
  });
  it('不混用其他作品、全局任务、前文查找或未知任务', () => {
    const roles = buildReferenceAgentRoles({
      ...input,
      records: [
        record('foreign', { projectId: 'other' }),
        record('global', { projectId: null }),
        record('recall', { memoryRecall: true, taskType: 'validate' }),
        record('unknown', { taskType: 'unknown' }),
      ],
    });
    expect(roles.every((role) => role.currentTask === null && role.latestTask === null)).toBe(true);
  });
  it('保留失败、取消及其产物，已结束记录不被旧活动快照显示为忙碌', () => {
    const cancelled = record('cancelled', {
      status: 'cancelled',
      statusLabel: '已取消',
      partialAvailable: true,
    });
    const roles = buildReferenceAgentRoles({
      ...input,
      tasks: [
        contractInput({
          taskId: 'cancelled',
          taskType: 'chapter',
          projectId: project.projectId,
          status: 'running',
        }),
      ],
      records: [cancelled],
    });
    expect(roles.find((role) => role.id === 'writer')).toMatchObject({
      activeCount: 0,
      currentTask: null,
      latestTask: cancelled,
      status: 'unconfigured',
    });
  });
  it('项目不可读取时不展示缓存中的工作产物', () => {
    const roles = buildReferenceAgentRoles({
      ...input,
      records: [record('old')],
      capabilities: {
        ...input.capabilities,
        project: { ...input.capabilities.project, projectReadable: false },
      },
    });
    expect(
      roles.every(
        (role) => role.latestTask === null && role.currentTask === null && !role.entryEnabled,
      ),
    ).toBe(true);
  });
  it('审核者检查内容，清理者整理设定，不再同名重复入口', () => {
    const roles = buildReferenceAgentRoles(input);
    expect(roles.find((role) => role.id === 'auditor')?.entryLabel).toBe('检查作品');
    expect(roles.find((role) => role.id === 'cleaner')?.entryLabel).toBe('整理设定');
    expect(roles.find((role) => role.id === 'cleaner')?.outputLabel).toBe('待确认的设定变化');
  });
});
