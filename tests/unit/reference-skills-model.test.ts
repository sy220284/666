import { describe, expect, it, vi } from 'vitest';

import {
  REFERENCE_SKILLS,
  REFERENCE_WORKFLOW_STAGES,
  filterReferenceSkills,
  getReferenceWorkflowStages,
  referenceSkillAvailability,
  openReferenceSkill,
  toggleReferenceWorkflowStage,
} from '../../apps/desktop/renderer/src/features/reference-skills/reference-skills-model.js';

const ready = { projectId: 'project-a', readOnly: false, providerAvailable: true, pending: false };

describe('技能中心真实能力与打开条件', () => {
  it('只展示已接入的八种AI任务，分类和名称可搜索', () => {
    expect(
      new Set(REFERENCE_SKILLS.flatMap((skill) => (skill.taskType ? [skill.taskType] : []))),
    ).toEqual(
      new Set([
        'idea_explore',
        'skeleton',
        'chapter',
        'rewrite',
        'merge',
        'validate',
        'state_extract',
        'journal_summarize',
      ]),
    );
    expect(new Set(REFERENCE_SKILLS.map((skill) => skill.id)).size).toBe(REFERENCE_SKILLS.length);
    expect(filterReferenceSkills('all', '扩写').map((skill) => skill.id)).toContain('chapter');
    expect(filterReferenceSkills('planning', '扩写')).toEqual([]);
    expect(filterReferenceSkills('all', '  根本不存在的技能  ')).toEqual([]);
  });

  it('项目、只读和模型条件分开，离线本地功能仍能用', () => {
    const writing = REFERENCE_SKILLS.find((skill) => skill.id === 'chapter')!;
    const material = REFERENCE_SKILLS.find((skill) => skill.id === 'materials')!;
    expect(referenceSkillAvailability(writing, ready)).toBe('ready');
    expect(referenceSkillAvailability(writing, { ...ready, projectId: null })).toBe('project');
    expect(referenceSkillAvailability(writing, { ...ready, readOnly: true })).toBe('read-only');
    expect(referenceSkillAvailability(writing, { ...ready, providerAvailable: false })).toBe(
      'model',
    );
    expect(referenceSkillAvailability(material, { ...ready, providerAvailable: false })).toBe(
      'ready',
    );
    expect(referenceSkillAvailability(material, { ...ready, readOnly: true })).toBe('ready');
    expect(referenceSkillAvailability(material, { ...ready, pending: true })).toBe('busy');
  });
});

it('opens local inspiration, deterministic checks and journal without model connection', () => {
  const context = { ...ready, providerAvailable: false };
  const actions = {
    onNavigate: vi.fn(),
    onWritingAction: vi.fn(),
    onOpenDelivery: vi.fn(),
    onOpenJournal: vi.fn(),
    onOpenStateReview: vi.fn(),
  };
  for (const [id, destination] of [
    ['idea', 'inspiration'],
    ['validate', 'evaluation'],
    ['journal', null],
  ] as const) {
    const skill = REFERENCE_SKILLS.find((item) => item.id === id)!;
    expect(referenceSkillAvailability(skill, context)).toBe('ready');
    actions.onNavigate.mockClear();
    actions.onOpenJournal.mockClear();
    openReferenceSkill(skill, context, actions);
    if (destination) expect(actions.onNavigate).toHaveBeenCalledWith(destination);
    else expect(actions.onOpenJournal).toHaveBeenCalledOnce();
    expect(actions.onNavigate).not.toHaveBeenCalledWith('agents');
  }
});

describe('按作品选择创作流程', () => {
  it('旧项目默认五段，读取当前作品保存的选择', () => {
    expect(getReferenceWorkflowStages({}, 'project-a')).toEqual([
      'inspiration',
      'planning',
      'writing',
      'review',
      'delivery',
    ]);
    expect(REFERENCE_WORKFLOW_STAGES.map((stage) => stage.id)).toEqual([
      'inspiration',
      'planning',
      'writing',
      'review',
      'delivery',
    ]);
    expect(
      getReferenceWorkflowStages(
        {
          projectPreferences: [
            { projectId: 'project-a', workflowStages: ['writing', 'review', 'delivery'] },
            { projectId: 'project-b', workflowStages: ['review', 'delivery'] },
          ],
        },
        'project-a',
      ),
    ).toEqual(['writing', 'review', 'delivery']);
  });

  it('可选择构思、规划、生成，但不能移除复盘和输出，顺序保持有效', () => {
    const stages = ['writing', 'review', 'delivery'] as const;
    expect(toggleReferenceWorkflowStage(stages, 'planning')).toEqual([
      'planning',
      'writing',
      'review',
      'delivery',
    ]);
    expect(toggleReferenceWorkflowStage(stages, 'writing')).toEqual(['review', 'delivery']);
    expect(toggleReferenceWorkflowStage(stages, 'review')).toEqual(stages);
    expect(toggleReferenceWorkflowStage(stages, 'delivery')).toEqual(stages);
  });
});

describe('技能打开对应作者工具', () => {
  it('进入真实改写模式，不直接提交模型或修改作品', () => {
    const actions = {
      onNavigate: vi.fn(),
      onWritingAction: vi.fn(),
      onOpenDelivery: vi.fn(),
      onOpenJournal: vi.fn(),
      onOpenStateReview: vi.fn(),
    };
    const skill = REFERENCE_SKILLS.find((item) => item.id === 'rewrite')!;
    openReferenceSkill(skill, ready, actions);
    expect(actions.onWritingAction).toHaveBeenCalledWith('rewrite');
    expect(actions.onNavigate).not.toHaveBeenCalled();
    openReferenceSkill(skill, { ...ready, projectId: null }, actions);
    expect(actions.onNavigate).toHaveBeenLastCalledWith('projects');
    openReferenceSkill(skill, { ...ready, providerAvailable: false }, actions);
    expect(actions.onNavigate).toHaveBeenLastCalledWith('agents');
    openReferenceSkill(skill, { ...ready, readOnly: true }, actions);
    openReferenceSkill(skill, { ...ready, pending: true }, actions);
    expect(actions.onWritingAction).toHaveBeenCalledTimes(1);
  });

  it('状态提取直达确认页，不误入设定编辑', () => {
    const actions = {
      onNavigate: vi.fn(),
      onWritingAction: vi.fn(),
      onOpenDelivery: vi.fn(),
      onOpenJournal: vi.fn(),
      onOpenStateReview: vi.fn(),
    };
    openReferenceSkill(
      REFERENCE_SKILLS.find((item) => item.id === 'state')!,
      ready,
      actions,
    );
    expect(actions.onOpenStateReview).toHaveBeenCalledOnce();
    expect(actions.onNavigate).not.toHaveBeenCalled();
    expect(actions.onWritingAction).not.toHaveBeenCalled();
    expect(actions.onOpenJournal).not.toHaveBeenCalled();
  });

  it('资料、成稿和日志保持各自入口', () => {
    const actions = {
      onNavigate: vi.fn(),
      onWritingAction: vi.fn(),
      onOpenDelivery: vi.fn(),
      onOpenJournal: vi.fn(),
      onOpenStateReview: vi.fn(),
    };
    for (const id of ['materials', 'delivery', 'journal']) {
      openReferenceSkill(
        REFERENCE_SKILLS.find((item) => item.id === id)!,
        ready,
        actions,
      );
    }
    expect(actions.onNavigate).toHaveBeenCalledWith('materials');
    expect(actions.onOpenDelivery).toHaveBeenCalledOnce();
    expect(actions.onOpenJournal).toHaveBeenCalledOnce();
    expect(actions.onWritingAction).not.toHaveBeenCalled();
  });
});
