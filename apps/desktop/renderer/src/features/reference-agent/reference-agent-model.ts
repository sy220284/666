import type { ProjectWorkspaceSummary, ProviderSummary, TaskSnapshot } from '@worldforge/contracts';

import type { WorkbenchIconName } from '../../components/workbench-icon.js';
import type { AiReadiness } from '../../runtime/ai-readiness.js';
import type { CapabilityMatrix } from '../../runtime/capability-matrix.js';
import type { ReferenceTaskRecord } from './reference-task-model.js';

export type ReferenceAgentRoleId =
  'assembler' | 'writer' | 'auditor' | 'merger' | 'tracker' | 'cleaner';
export type ReferenceAgentStatus =
  | 'running'
  | 'queued'
  | 'local'
  | 'connected'
  | 'unverified'
  | 'unconfigured'
  | 'closed'
  | 'readonly'
  | 'unavailable';

export interface ReferenceAgentRole {
  readonly id: ReferenceAgentRoleId;
  readonly englishName: string;
  readonly name: string;
  readonly summary: string;
  readonly entryLabel: string;
  readonly outputLabel: string;
  readonly icon: WorkbenchIconName;
  readonly tone: 'gold' | 'red' | 'olive';
  readonly needsModel: boolean;
  readonly taskTypes: readonly string[];
}

/** These are entry points into existing author-controlled tools, not six background processes. */
export const REFERENCE_AGENT_ROLES: readonly ReferenceAgentRole[] = [
  {
    id: 'assembler',
    englishName: 'Assembler',
    name: '组装者',
    summary: '统筹规划 · 任务分解',
    entryLabel: '规划作品',
    outputLabel: '情节骨架与章节安排',
    icon: 'plan',
    tone: 'gold',
    needsModel: false,
    taskTypes: ['skeleton', 'idea_explore'],
  },
  {
    id: 'writer',
    englishName: 'Writer',
    name: '执笔者',
    summary: '内容生成 · 风格驱动',
    entryLabel: '生成建议稿',
    outputLabel: '待审阅的正文与改写稿',
    icon: 'write',
    tone: 'red',
    needsModel: true,
    taskTypes: ['chapter', 'rewrite', 'draft.generate', 'candidate.rewrite'],
  },
  {
    id: 'auditor',
    englishName: 'Auditor',
    name: '审核者',
    summary: '逻辑校验 · 质量评估',
    entryLabel: '检查作品',
    outputLabel: '检查结果与修改建议',
    icon: 'shield',
    tone: 'gold',
    needsModel: false,
    taskTypes: ['validate', 'candidate_semantic_review', 'validation.run'],
  },
  {
    id: 'merger',
    englishName: 'Merger',
    name: '合并者',
    summary: '内容整合 · 冲突处理',
    entryLabel: '融合建议稿',
    outputLabel: '待审阅的融合稿',
    icon: 'research',
    tone: 'gold',
    needsModel: true,
    taskTypes: ['merge', 'candidate.merge', 'candidate.diff', 'candidate.apply'],
  },
  {
    id: 'tracker',
    englishName: 'Tracker',
    name: '追踪者',
    summary: '进度管理 · 版本追溯',
    entryLabel: '查看版本',
    outputLabel: '历史版本与创作复盘',
    icon: 'history',
    tone: 'gold',
    needsModel: false,
    taskTypes: ['journal_summarize', 'version.create', 'backup.create', 'export.create'],
  },
  {
    id: 'cleaner',
    englishName: 'Cleaner',
    name: '清理者',
    summary: '状态整理 · 设定对齐',
    entryLabel: '整理设定',
    outputLabel: '待确认的设定变化',
    icon: 'check',
    tone: 'olive',
    needsModel: false,
    taskTypes: ['state_extract', 'state.extract', 'search.rebuild'],
  },
];

export interface ReferenceAgentRoleView extends ReferenceAgentRole {
  readonly status: ReferenceAgentStatus;
  readonly statusLabel: string;
  readonly activeCount: number;
  readonly entryEnabled: boolean;
  readonly currentTask: ReferenceTaskRecord | null;
  readonly latestTask: ReferenceTaskRecord | null;
}

export interface ReferenceAgentModelInput {
  readonly project: ProjectWorkspaceSummary | null;
  readonly providers: readonly ProviderSummary[];
  readonly tasks: readonly TaskSnapshot[];
  readonly records?: readonly ReferenceTaskRecord[];
  readonly aiReadiness: AiReadiness;
  readonly capabilities: CapabilityMatrix;
}

export function buildReferenceAgentRoles(
  input: ReferenceAgentModelInput,
): readonly ReferenceAgentRoleView[] {
  const entryEnabled =
    input.project !== null &&
    input.capabilities.application.coreAvailable &&
    input.capabilities.project.projectReadable;
  return REFERENCE_AGENT_ROLES.map((role) => {
    const records = (entryEnabled ? (input.records ?? []) : [])
      .filter(
        (record) =>
          input.project !== null &&
          record.projectId === input.project.projectId &&
          !record.memoryRecall &&
          role.taskTypes.includes(record.taskType),
      )
      .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt));
    const currentTask =
      records.find((record) => record.status === 'running') ??
      records.find((record) => record.status === 'queued') ??
      null;
    const latestTask =
      records.find((record) => record.status !== 'running' && record.status !== 'queued') ?? null;
    const active = (input.records ? records : input.tasks).filter(
      (task) =>
        input.project !== null &&
        task.projectId === input.project.projectId &&
        role.taskTypes.includes(task.taskType) &&
        (task.status === 'running' || task.status === 'queued'),
    );
    const state = roleState(role, input, active);
    return { ...role, ...state, activeCount: active.length, entryEnabled, currentTask, latestTask };
  });
}

function roleState(
  role: ReferenceAgentRole,
  input: ReferenceAgentModelInput,
  active: readonly Pick<TaskSnapshot, 'status'>[],
): Pick<ReferenceAgentRoleView, 'status' | 'statusLabel'> {
  if (!input.project) return { status: 'closed', statusLabel: '未打开项目' };
  if (!input.capabilities.application.coreAvailable || !input.capabilities.project.projectReadable)
    return { status: 'unavailable', statusLabel: '暂不可用' };
  if (active.some((task) => task.status === 'running'))
    return { status: 'running', statusLabel: `进行中 ${active.length}` };
  if (active.length > 0) return { status: 'queued', statusLabel: `等待中 ${active.length}` };
  if (!input.capabilities.project.projectWritable)
    return { status: 'readonly', statusLabel: '只读查看' };
  if (!role.needsModel) return { status: 'local', statusLabel: '本地可用' };
  if (input.providers.length === 0) return { status: 'unconfigured', statusLabel: '待连接' };
  const verifiedProvider = input.providers.some(
    (provider) => provider.id === input.aiReadiness.providerId,
  );
  if (input.aiReadiness.status === 'ready' && verifiedProvider)
    return { status: 'connected', statusLabel: '已连接' };
  return { status: 'unverified', statusLabel: '待验证' };
}
