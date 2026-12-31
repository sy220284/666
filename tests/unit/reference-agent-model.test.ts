import type {
  GenerationRun,
  ProjectWorkspaceSummary,
  ProviderSummary,
  TaskSnapshot,
} from '@worldforge/contracts';
import { describe, expect, it } from 'vitest';

import {
  buildReferenceAgentRoles,
  REFERENCE_AGENT_ROLES,
} from '../../apps/desktop/renderer/src/features/reference-agent/reference-agent-model.js';
import {
  buildReferenceTaskRecords,
  referenceTaskElapsed,
  referenceTaskMatchesFilter,
} from '../../apps/desktop/renderer/src/features/reference-agent/reference-task-model.js';
import { deriveCapabilityMatrix } from '../../apps/desktop/renderer/src/runtime/capability-matrix.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const projectId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const project: ProjectWorkspaceSummary = {
  projectId,
  name: '长夜行舟',
  channel: '男频',
  workspacePath: '/works/test',
  schemaVersion: 1,
  databaseMode: 'read-write',
  compatibility: 'current',
  readOnlyReason: null,
  createdAt: '2026-12-30T00:00:00.000Z',
};
const provider: ProviderSummary = contractInput({
  id: 'local-model',
  name: '本地模型',
  protocol: 'openai_compatible',
  model: 'writer',
  credentialConfigured: false,
});
const capabilities = deriveCapabilityMatrix({
  hydrated: true,
  coreStatus: contractInput({ status: 'healthy' }),
  project,
  providerCount: 1,
  verifiedProviderCount: 0,
});
function snapshot(taskId: string, changes: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    taskId,
    taskType: 'chapter',
    projectId,
    status: 'running',
    stage: 'calling_model',
    lastSequence: 2,
    startedAt: '2026-12-30T01:00:00.000Z',
    elapsedMs: 2000,
    ...changes,
  };
}
function run(taskId: string, changes: Partial<GenerationRun> = {}): GenerationRun {
  return {
    runId: `run-${taskId}`,
    taskId,
    projectId,
    chapterId: 'chapter-a',
    scopeType: 'chapter',
    scopeId: 'chapter-a',
    requestId: 'request-a',
    baseDraftId: null,
    baseDraftRevision: null,
    runType: 'chapter',
    promptId: 'chapter',
    promptVersion: 1,
    outputMode: 'text',
    providerId: 'local-model',
    actualModel: 'writer',
    supportStatus: 'verified',
    status: 'succeeded',
    stage: 'completed',
    retryCount: 0,
    inputTokens: null,
    outputTokens: null,
    errorCode: null,
    retryable: null,
    partialStatus: 'unavailable',
    resultRefs: [{ resultType: 'candidate', resultId: 'candidate-a', candidateKind: 'prose' }],
    createdAt: '2026-12-30T01:00:00.000Z',
    startedAt: '2026-12-30T01:00:01.000Z',
    finishedAt: '2026-12-30T01:00:05.000Z',
    ...changes,
  };
}

describe('参考图六角色真实状态', () => {
  const input = {
    project,
    providers: [provider],
    tasks: [] as readonly TaskSnapshot[],
    aiReadiness: { status: 'not-verified' as const, providerId: null, message: '待验证' },
    capabilities,
  };
  it('保留原图六角色名称与分工且不把配置等同在线', () => {
    expect(REFERENCE_AGENT_ROLES.map((role) => role.englishName)).toEqual([
      'Assembler',
      'Writer',
      'Auditor',
      'Merger',
      'Tracker',
      'Cleaner',
    ]);
    const roles = buildReferenceAgentRoles(input);
    expect(roles.map((role) => role.name)).toEqual([
      '组装者',
      '执笔者',
      '审核者',
      '合并者',
      '追踪者',
      '清理者',
    ]);
    expect(roles.find((role) => role.id === 'writer')?.statusLabel).toBe('待验证');
    expect(roles.find((role) => role.id === 'tracker')?.statusLabel).toBe('本地可用');
    expect(roles.some((role) => role.statusLabel === '在线')).toBe(false);
  });
  it('验证状态必须对应仍存在的连接，未打开项目禁用入口', () => {
    const ready = buildReferenceAgentRoles({
      ...input,
      aiReadiness: { status: 'ready', providerId: provider.id, message: '已验证' },
    });
    expect(ready.find((role) => role.id === 'writer')?.statusLabel).toBe('已连接');
    expect(
      buildReferenceAgentRoles({
        ...input,
        aiReadiness: { status: 'ready', providerId: 'removed', message: '旧验证' },
      }).find((role) => role.id === 'writer')?.statusLabel,
    ).toBe('待验证');
    expect(
      buildReferenceAgentRoles({ ...input, providers: [] }).find((role) => role.id === 'writer')
        ?.statusLabel,
    ).toBe('待连接');
    expect(
      buildReferenceAgentRoles({ ...input, project: null }).every(
        (role) => !role.entryEnabled && role.status === 'closed',
      ),
    ).toBe(true);
  });
  it('只用当前项目的真实任务计算忙闲，完成任务不计为活动', () => {
    const roles = buildReferenceAgentRoles({
      ...input,
      tasks: [
        snapshot('active'),
        snapshot('waiting', { status: 'queued' }),
        snapshot('foreign', { projectId: otherId }),
        snapshot('done', { status: 'succeeded' }),
        snapshot('plan', { taskType: 'skeleton', status: 'queued' }),
      ],
    });
    expect(roles.find((role) => role.id === 'writer')).toMatchObject({
      status: 'running',
      statusLabel: '进行中 2',
      activeCount: 2,
    });
    expect(roles.find((role) => role.id === 'assembler')).toMatchObject({
      status: 'queued',
      activeCount: 1,
    });
    expect(roles.find((role) => role.id === 'merger')?.activeCount).toBe(0);
  });
  it('只读和服务中断优先于连接就绪', () => {
    expect(
      buildReferenceAgentRoles({
        ...input,
        capabilities: {
          ...capabilities,
          project: { ...capabilities.project, projectWritable: false },
        },
      }).every((role) => role.status === 'readonly'),
    ).toBe(true);
    expect(
      buildReferenceAgentRoles({
        ...input,
        capabilities: {
          ...capabilities,
          application: { ...capabilities.application, coreAvailable: false },
        },
      }).every((role) => role.status === 'unavailable' && !role.entryEnabled),
    ).toBe(true);
  });
});

describe('任务队列：实时任务与已保存记录', () => {
  it('跨来源去重、只显示当前项目和全局任务，并保留真实结果', () => {
    const records = buildReferenceTaskRecords({
      projectId,
      tasks: [
        snapshot('active'),
        snapshot('other', { projectId: otherId }),
        snapshot('global', { projectId: undefined, taskType: 'backup.create' }),
      ],
      runs: [
        run('done'),
        run('active', { status: 'running', finishedAt: null }),
        run('foreign', { projectId: otherId }),
      ],
      observed: [],
    });
    expect(records).toHaveLength(3);
    expect(records.find((record) => record.taskId === 'active')).toMatchObject({
      runId: 'run-active',
      elapsedMs: 2000,
      chapterId: 'chapter-a',
      target: { route: 'candidates', generationMode: 'chapter' },
    });
    expect(records.find((record) => record.taskId === 'done')).toMatchObject({
      elapsedMs: 4000,
      resultCount: 1,
      cancellable: false,
    });
    expect(records.find((record) => record.taskId === 'global')?.target).toBeNull();
  });
  it('retains typed result identities from saved runs and live receipt updates', () => {
    const persisted = run('done', {
      resultRefs: [
        { resultType: 'candidate', resultId: 'candidate-one', candidateKind: 'prose' },
        { resultType: 'candidate', resultId: 'candidate-two', candidateKind: 'prose' },
      ],
    });
    const [record] = buildReferenceTaskRecords({
      projectId,
      tasks: [
        snapshot('done', {
          status: 'succeeded',
          resultRefs: [
            { resultType: 'candidate', resultId: 'candidate-two', candidateKind: 'prose' },
          ],
        }),
      ],
      runs: [persisted],
      observed: [],
    });
    expect(record?.target).toMatchObject({
      runId: 'run-done',
      promptId: 'chapter',
      resultRefs: [
        { resultType: 'candidate', resultId: 'candidate-one', candidateKind: 'prose' },
        { resultType: 'candidate', resultId: 'candidate-two', candidateKind: 'prose' },
      ],
    });
  });
  it('终态不被延迟的活动列表回滚，按真实序列采用事件快照', () => {
    const records = buildReferenceTaskRecords({
      projectId,
      tasks: [snapshot('done'), snapshot('live', { lastSequence: 3 })],
      runs: [run('done')],
      observed: [snapshot('live', { lastSequence: 2, stage: 'queued', status: 'queued' })],
    });
    expect(records.find((record) => record.taskId === 'done')?.status).toBe('succeeded');
    expect(records.find((record) => record.taskId === 'live')?.status).toBe('running');
    expect(records[0]?.taskId).toBe('live');
    expect(records.filter((r) => referenceTaskMatchesFilter(r, 'running'))).toHaveLength(1);
    expect(records.filter((r) => referenceTaskMatchesFilter(r, 'queued'))).toHaveLength(0);
  });
  it('失败与未完成稿可筛选，不伪造耗时、进度和自动重试', () => {
    const records = buildReferenceTaskRecords({
      projectId,
      tasks: [],
      runs: [
        run('failed', {
          status: 'failed',
          stage: 'failed',
          errorCode: 'PROVIDER_UNAVAILABLE',
          partialStatus: 'available',
        }),
        run('waiting', { status: 'queued', stage: 'queued', startedAt: null, finishedAt: null }),
      ],
      observed: [],
    });
    const failed = records.find((record) => record.taskId === 'failed');
    expect(failed).toMatchObject({
      errorLabel: '智能连接不可用',
      partialAvailable: true,
      cancellable: false,
    });
    expect(records.filter((record) => referenceTaskMatchesFilter(record, 'attention'))).toEqual([
      failed,
    ]);
    expect(records.filter((record) => referenceTaskMatchesFilter(record, 'queued'))).toHaveLength(
      1,
    );
    expect(records.filter((record) => referenceTaskMatchesFilter(record, 'all'))).toHaveLength(2);
    expect(
      records.filter((record) => referenceTaskMatchesFilter(record, 'succeeded')),
    ).toHaveLength(0);
    expect(records.find((record) => record.taskId === 'waiting')?.elapsedMs).toBeNull();
    expect(
      records.filter((r) => referenceTaskMatchesFilter(r, 'attention', '  智能连接  ')),
    ).toEqual([failed]);
    expect(records.filter((r) => referenceTaskMatchesFilter(r, 'queued', '智能连接'))).toHaveLength(
      0,
    );
    expect(
      records.filter((r) => referenceTaskMatchesFilter(r, 'all', '不存在的项目')),
    ).toHaveLength(0);
    expect(referenceTaskElapsed(null)).toBe('—');
    expect(referenceTaskElapsed(61234)).toBe('1分1秒');
    expect(referenceTaskElapsed(-1)).toBe('0秒');
  });
  it('所有已实现任务均回到对应工作区，未知任务不猜入口', () => {
    const types = [
      'skeleton',
      'rewrite',
      'merge',
      'validate',
      'state_extract',
      'idea_explore',
      'journal_summarize',
      'candidate.apply',
      'search.rebuild',
      'export.create',
      'version.create',
      'unknown.task',
    ];
    const records = buildReferenceTaskRecords({
      projectId,
      runs: [],
      observed: [],
      tasks: types.map((taskType) => snapshot(taskType, { taskType, status: 'cancelled' })),
    });
    const destinations = Object.fromEntries(
      records.map((record) => [record.taskType, record.target?.route ?? null]),
    );
    expect(destinations).toEqual({
      skeleton: 'candidates',
      rewrite: 'candidates',
      merge: 'candidates',
      validate: 'checks',
      state_extract: 'canon',
      idea_explore: 'planning',
      journal_summarize: 'journal',
      'candidate.apply': 'candidates',
      'search.rebuild': 'research',
      'export.create': 'recovery',
      'version.create': 'versions',
      'unknown.task': null,
    });
  });
  it('没有项目时不混入其他项目的历史和正文状态', () => {
    expect(
      buildReferenceTaskRecords({
        projectId: null,
        tasks: [snapshot('a')],
        runs: [run('b')],
        observed: [snapshot('c')],
      }),
    ).toEqual([]);
  });
});
