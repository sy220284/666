import type { GenerationRunType, ProjectPreference, WorkflowStageId } from '@worldforge/contracts';

import type { WorkbenchIconName } from '../../components/workbench-icon.js';
import type { ReferenceDestination } from '../../shell/reference-navigation.js';

export type ReferenceSkillCategory = 'planning' | 'writing' | 'review' | 'library';
export type ReferenceWritingMode = 'skeleton' | 'chapter' | 'rewrite' | 'merge';
export type ReferenceSkillAction =
  | { readonly type: 'destination'; readonly target: ReferenceDestination }
  | { readonly type: 'writing'; readonly mode: ReferenceWritingMode }
  | { readonly type: 'delivery' }
  | { readonly type: 'journal' }
  | { readonly type: 'state-review' };

export interface ReferenceSkill {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: ReferenceSkillCategory;
  readonly icon: WorkbenchIconName;
  readonly taskType?: GenerationRunType;
  readonly requiresModel?: boolean;
  readonly opensLocalWorkspace?: boolean;
  readonly readOnlyAvailable?: boolean;
  readonly action: ReferenceSkillAction;
}

export const REFERENCE_SKILL_CATEGORIES = [
  { id: 'all', label: '全部' },
  { id: 'planning', label: '构思规划' },
  { id: 'writing', label: '正文创作' },
  { id: 'review', label: '检查复盘' },
  { id: 'library', label: '创作资料' },
] as const;

// Every entry opens an existing author tool. Model execution remains in that tool's confirmation flow.
export const REFERENCE_SKILLS: readonly ReferenceSkill[] = [
  {
    id: 'idea',
    title: '灵感探索',
    description: '从一个念头，展开人物与故事方向。',
    category: 'planning',
    icon: 'lightbulb',
    taskType: 'idea_explore',
    opensLocalWorkspace: true,
    action: { type: 'destination', target: 'inspiration' },
  },
  {
    id: 'plot',
    title: '大纲规划',
    description: '组织分卷、剧情节点和伏笔。',
    category: 'planning',
    icon: 'plan',
    readOnlyAvailable: true,
    action: { type: 'destination', target: 'plot' },
  },
  {
    id: 'skeleton',
    title: '情节骨架',
    description: '先定事件、动机与转折，再写正文。',
    category: 'planning',
    icon: 'plan',
    taskType: 'skeleton',
    action: { type: 'writing', mode: 'skeleton' },
  },
  {
    id: 'chapter',
    title: '正文扩写',
    description: '根据章节目标或骨架生成建议稿。',
    category: 'writing',
    icon: 'write',
    taskType: 'chapter',
    action: { type: 'writing', mode: 'chapter' },
  },
  {
    id: 'rewrite',
    title: '局部改写',
    description: '保留选中内容的意图，调整语言表达。',
    category: 'writing',
    icon: 'write',
    taskType: 'rewrite',
    action: { type: 'writing', mode: 'rewrite' },
  },
  {
    id: 'merge',
    title: '多稿融合',
    description: '挑选各稿的好段落，组合成新建议稿。',
    category: 'writing',
    icon: 'canon',
    taskType: 'merge',
    action: { type: 'writing', mode: 'merge' },
  },
  {
    id: 'style-transfer',
    title: '风格迁移',
    description: '参考已选文风，重新表达当前内容。',
    category: 'writing',
    icon: 'sparkle',
    requiresModel: true,
    action: { type: 'destination', target: 'style-transfer' },
  },
  {
    id: 'validate',
    title: '作品评估',
    description: '检查情节、人物与前文是否一致。',
    category: 'review',
    icon: 'check',
    taskType: 'validate',
    opensLocalWorkspace: true,
    action: { type: 'destination', target: 'evaluation' },
  },
  {
    id: 'state',
    title: '状态提取',
    description: '整理正文中的人物变化，逐项确认。',
    category: 'review',
    icon: 'canon',
    taskType: 'state_extract',
    action: { type: 'state-review' },
  },
  {
    id: 'journal',
    title: '创作复盘',
    description: '回顾创作记录，梳理下一步。',
    category: 'review',
    icon: 'history',
    taskType: 'journal_summarize',
    opensLocalWorkspace: true,
    action: { type: 'journal' },
  },
  {
    id: 'style',
    title: '文风管理',
    description: '保存样章与表达偏好，供创作使用。',
    category: 'library',
    icon: 'write',
    readOnlyAvailable: true,
    action: { type: 'destination', target: 'style' },
  },
  {
    id: 'materials',
    title: '素材库',
    description: '整理笔记、附件与参考资料。',
    category: 'library',
    icon: 'research',
    readOnlyAvailable: true,
    action: { type: 'destination', target: 'materials' },
  },
  {
    id: 'knowledge',
    title: '知识库',
    description: '查看人物、世界规则和已确认事实。',
    category: 'library',
    icon: 'book',
    readOnlyAvailable: true,
    action: { type: 'destination', target: 'knowledge' },
  },
  {
    id: 'delivery',
    title: '成稿输出',
    description: '选择已保存的版本，导出或存档。',
    category: 'library',
    icon: 'export',
    readOnlyAvailable: true,
    action: { type: 'delivery' },
  },
];

export function filterReferenceSkills(
  category: 'all' | ReferenceSkillCategory,
  query: string,
): readonly ReferenceSkill[] {
  const needle = query.trim().toLocaleLowerCase();
  return REFERENCE_SKILLS.filter(
    (skill) =>
      (category === 'all' || skill.category === category) &&
      (!needle || `${skill.title} ${skill.description}`.toLocaleLowerCase().includes(needle)),
  );
}

export interface ReferenceSkillContext {
  readonly projectId: string | null;
  readonly readOnly: boolean;
  readonly providerAvailable: boolean;
  readonly pending: boolean;
}

export function referenceSkillAvailability(
  skill: ReferenceSkill,
  context: ReferenceSkillContext,
): 'ready' | 'project' | 'read-only' | 'model' | 'busy' {
  if (context.pending) return 'busy';
  if (!context.projectId) return 'project';
  if (context.readOnly && !skill.readOnlyAvailable) return 'read-only';
  if (
    !skill.opensLocalWorkspace &&
    (skill.taskType || skill.requiresModel) &&
    !context.providerAvailable
  )
    return 'model';
  return 'ready';
}

export interface ReferenceWorkflowStage {
  readonly id: WorkflowStageId;
  readonly title: string;
  readonly detail: string;
  readonly icon: WorkbenchIconName;
  readonly required: boolean;
  readonly action: ReferenceSkillAction;
}

export const REFERENCE_WORKFLOW_STAGES: readonly ReferenceWorkflowStage[] = [
  {
    id: 'inspiration',
    title: '创世构思',
    detail: '世界观 / 题材 / 设定',
    icon: 'lightbulb',
    required: false,
    action: { type: 'destination', target: 'inspiration' },
  },
  {
    id: 'planning',
    title: '定纲规划',
    detail: '大纲 / 细纲 / 伏笔',
    icon: 'plan',
    required: false,
    action: { type: 'destination', target: 'plot' },
  },
  {
    id: 'writing',
    title: '逐章生成',
    detail: '骨架 / 扩写 / 润色',
    icon: 'write',
    required: false,
    action: { type: 'writing', mode: 'chapter' },
  },
  {
    id: 'review',
    title: '内容复盘',
    detail: '逻辑 / 连贯 / 优化',
    icon: 'check',
    required: true,
    action: { type: 'destination', target: 'evaluation' },
  },
  {
    id: 'delivery',
    title: '成稿输出',
    detail: '导出 / 存档',
    icon: 'export',
    required: true,
    action: { type: 'delivery' },
  },
];

export function getReferenceWorkflowStages(
  settings: { readonly projectPreferences?: readonly ProjectPreference[] },
  projectId: string | null,
): readonly WorkflowStageId[] {
  return (
    settings.projectPreferences?.find((item) => item.projectId === projectId)?.workflowStages ??
    REFERENCE_WORKFLOW_STAGES.map((stage) => stage.id)
  );
}

export function toggleReferenceWorkflowStage(
  stages: readonly WorkflowStageId[],
  stageId: WorkflowStageId,
): readonly WorkflowStageId[] {
  const stage = REFERENCE_WORKFLOW_STAGES.find((item) => item.id === stageId);
  if (!stage || stage.required) return stages;
  const selected = new Set(stages);
  if (selected.has(stageId)) selected.delete(stageId);
  else selected.add(stageId);
  return REFERENCE_WORKFLOW_STAGES.filter((item) => item.required || selected.has(item.id)).map(
    (item) => item.id,
  );
}

export interface ReferenceSkillActions {
  readonly onNavigate: (destination: ReferenceDestination) => void;
  readonly onWritingAction: (mode: ReferenceWritingMode) => void;
  readonly onOpenDelivery: () => void;
  readonly onOpenJournal: () => void;
  readonly onOpenStateReview: () => void;
}

export function openReferenceSkill(
  skill: ReferenceSkill,
  context: ReferenceSkillContext,
  actions: ReferenceSkillActions,
): void {
  const availability = referenceSkillAvailability(skill, context);
  if (availability === 'busy' || availability === 'read-only') return;
  if (availability === 'project') return actions.onNavigate('projects');
  if (availability === 'model') return actions.onNavigate('agents');
  const action = skill.action;
  if (action.type === 'destination') actions.onNavigate(action.target);
  else if (action.type === 'writing') actions.onWritingAction(action.mode);
  else if (action.type === 'delivery') actions.onOpenDelivery();
  else if (action.type === 'state-review') actions.onOpenStateReview();
  else actions.onOpenJournal();
}
