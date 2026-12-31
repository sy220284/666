import { useEffect, useRef, useState } from 'react';

import type { AppSettings, AppSettingsUpdate, WorkflowStageId } from '@worldforge/contracts';

import {
  ReferenceWorkflowProgress,
  type ReferenceWorkflowProgressSource,
} from './reference-workflow-progress.js';

import { WorkbenchIcon } from '../../components/workbench-icon.js';
import { useUnsavedChangesGuard } from '../../runtime/unsaved-changes.js';
import {
  REFERENCE_SKILL_CATEGORIES,
  REFERENCE_WORKFLOW_STAGES,
  filterReferenceSkills,
  getReferenceWorkflowStages,
  openReferenceSkill,
  referenceSkillAvailability,
  toggleReferenceWorkflowStage,
  type ReferenceSkill,
  type ReferenceSkillActions,
  type ReferenceSkillCategory,
  type ReferenceSkillContext,
} from './reference-skills-model.js';

export interface ReferenceSkillsPageProps extends ReferenceSkillActions, ReferenceSkillContext {
  readonly projectName?: string;
}

export interface ReferenceWorkflowPageProps extends ReferenceSkillsPageProps {
  readonly progress?: ReferenceWorkflowProgressSource;
  readonly settings: AppSettings;
  readonly onSaveSettings: (update: AppSettingsUpdate) => Promise<boolean>;
}

const availabilityLabels = {
  ready: '打开工具',
  project: '先打开作品',
  'read-only': '只读作品',
  model: '连接模型',
  busy: '请稍候',
} as const;

export function ReferenceSkillsPage(props: ReferenceSkillsPageProps) {
  const [category, setCategory] = useState<'all' | ReferenceSkillCategory>('all');
  const [query, setQuery] = useState('');
  const skills = filterReferenceSkills(category, query);
  const search = useRef<HTMLInputElement>(null);
  return (
    <section className="reference-skills-page" aria-labelledby="reference-skills-title">
      <header className="reference-skills-heading" data-study-banner>
        <div>
          <p className="reference-skills-eyebrow">创作工具</p>
          <h1 id="reference-skills-title">技能中心</h1>
          <p>选一个工具，继续你的创作。</p>
        </div>
      </header>
      <div className="reference-skills-toolbar">
        <div className="reference-skills-filters" aria-label="技能分类">
          {REFERENCE_SKILL_CATEGORIES.map((item) => (
            <button
              type="button"
              key={item.id}
              aria-pressed={category === item.id}
              onClick={() => setCategory(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <label className="reference-skills-search">
          <WorkbenchIcon name="search" />
          <input
            type="search"
            ref={search}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索技能"
            aria-label="搜索技能"
          />
        </label>
        <button
          type="button"
          className="secondary-button"
          onClick={() => props.onNavigate('workflow')}
          disabled={props.pending}
        >
          <WorkbenchIcon name="plan" />
          自定义流程
        </button>
      </div>
      <div className="reference-skills-context">
        <span>{props.projectId ? (props.projectName ?? '当前作品') : '未打开作品'}</span>
        <span>
          {props.readOnly
            ? '只读'
            : props.providerAvailable
              ? '模型已连接'
              : '本地工具可用 · 模型待连接'}
        </span>
      </div>
      {skills.length ? (
        <div className="reference-skills-grid">
          {skills.map((skill) => (
            <SkillCard key={skill.id} skill={skill} context={props} />
          ))}
        </div>
      ) : (
        <div className="reference-skills-empty">
          <WorkbenchIcon name="search" />
          <h2>没有找到对应技能</h2>
          <p>试试“扩写”“文风”或“素材”。</p>
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setCategory('all');
              search.current?.focus();
            }}
          >
            查看全部
          </button>
        </div>
      )}
      <p className="reference-skills-footnote">AI 内容先保存为建议稿，采用前由你确认。</p>
    </section>
  );
}

function SkillCard({
  skill,
  context,
}: {
  readonly skill: ReferenceSkill;
  readonly context: ReferenceSkillsPageProps;
}) {
  const availability = referenceSkillAvailability(skill, context);
  return (
    <article className="reference-skill-card" data-skill-category={skill.category}>
      <div className="reference-skill-card-top">
        <span className="reference-skill-icon">
          <WorkbenchIcon name={skill.icon} />
        </span>
        <span className="reference-skill-type">
          {skill.taskType || skill.requiresModel ? 'AI 辅助' : '本地工具'}
        </span>
      </div>
      <h2>{skill.title}</h2>
      <p>{skill.description}</p>
      <button
        type="button"
        data-reference-skill-open={skill.id}
        disabled={availability === 'read-only' || availability === 'busy'}
        onClick={() => openReferenceSkill(skill, context, context)}
      >
        {availabilityLabels[availability]}
        <WorkbenchIcon name="arrow" />
      </button>
    </article>
  );
}

export function ReferenceWorkflowPage(props: ReferenceWorkflowPageProps) {
  if (!props.projectId) {
    return (
      <section className="reference-skills-page" aria-labelledby="reference-workflow-title">
        <header className="reference-skills-heading">
          <div>
            <h1 id="reference-workflow-title">自定义流程</h1>
            <p>为每部作品安排适合的创作步骤。</p>
          </div>
        </header>
        <div className="reference-skills-empty">
          <WorkbenchIcon name="folder" />
          <h2>先选择一部作品</h2>
          <p>流程会单独保存在这部作品的偏好中。</p>
          <button
            type="button"
            disabled={props.pending}
            onClick={() => props.onNavigate('projects')}
          >
            打开作品
          </button>
        </div>
      </section>
    );
  }
  return <WorkflowEditor key={props.projectId} {...props} projectId={props.projectId} />;
}

const workflowPresets: readonly {
  readonly id: string;
  readonly label: string;
  readonly stages: readonly WorkflowStageId[];
}[] = [
  {
    id: 'complete',
    label: '从零创作',
    stages: ['inspiration', 'planning', 'writing', 'review', 'delivery'],
  },
  { id: 'draft-ready', label: '已有大纲', stages: ['writing', 'review', 'delivery'] },
  { id: 'review-only', label: '成稿检查', stages: ['review', 'delivery'] },
];

function WorkflowEditor(props: ReferenceWorkflowPageProps & { readonly projectId: string }) {
  const initial = getReferenceWorkflowStages(props.settings, props.projectId);
  const [stages, setStages] = useState<readonly WorkflowStageId[]>(initial);
  const [confirmedStages, setConfirmedStages] = useState(initial);
  const [persisted, setPersisted] = useState(
    Boolean(
      props.settings.projectPreferences?.find((item) => item.projectId === props.projectId)
        ?.workflowStages,
    ),
  );
  const { markDirty, clearDirty } = useUnsavedChangesGuard('创作流程');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const savingRef = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const dirty = stages.join('|') !== confirmedStages.join('|');
  const disabled = props.pending || props.readOnly || saving;
  const selected = REFERENCE_WORKFLOW_STAGES.filter((stage) => stages.includes(stage.id));

  const changeStages = (next: readonly WorkflowStageId[]): void => {
    setStages(next);
    setNotice('');
    if (next.join('|') === confirmedStages.join('|')) clearDirty();
    else markDirty();
  };

  const save = async (): Promise<void> => {
    if (disabled || savingRef.current || !dirty) return;
    savingRef.current = true;
    setSaving(true);
    setNotice('');
    const submitted = [...stages];
    try {
      const saved = await props.onSaveSettings({
        projectPreference: { projectId: props.projectId, workflowStages: submitted },
      });
      if (!active.current) return;
      if (saved) {
        setConfirmedStages(submitted);
        setPersisted(true);
        clearDirty();
        setNotice('已保存到这部作品。');
      } else setNotice('保存失败，修改仍在，可重试。');
    } catch {
      if (active.current) setNotice('保存失败，修改仍在，可重试。');
    } finally {
      savingRef.current = false;
      if (active.current) setSaving(false);
    }
  };

  return (
    <section
      className="reference-skills-page reference-workflow-page"
      aria-labelledby="reference-workflow-title"
      aria-busy={saving}
    >
      <header className="reference-skills-heading">
        <div>
          <p className="reference-skills-eyebrow">{props.projectName ?? '当前作品'}</p>
          <h1 id="reference-workflow-title">自定义流程</h1>
          <p>保留需要的步骤，把精力留给创作。</p>
        </div>
        <button
          type="button"
          className="secondary-button"
          disabled={saving || props.pending}
          onClick={() => props.onNavigate('skills')}
        >
          技能中心
          <WorkbenchIcon name="arrow" />
        </button>
      </header>
      {props.readOnly ? (
        <p className="reference-workflow-readonly">作品只读，可查看当前流程。</p>
      ) : null}
      <div className="reference-workflow-layout">
        <div className="reference-workflow-config">
          <section
            className="reference-workflow-presets"
            aria-labelledby="reference-workflow-presets-title"
          >
            <h2 id="reference-workflow-presets-title">从常用流程开始</h2>
            <div className="reference-workflow-preset-options">
              {workflowPresets.map((preset) => (
                <button
                  type="button"
                  key={preset.id}
                  data-reference-workflow-preset={preset.id}
                  disabled={disabled}
                  aria-pressed={stages.join('|') === preset.stages.join('|')}
                  onClick={() => {
                    changeStages(preset.stages);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </section>
          <section aria-labelledby="reference-workflow-select-title">
            <h2 id="reference-workflow-select-title">选择步骤</h2>
            <ol className="reference-workflow-stage-list">
              {REFERENCE_WORKFLOW_STAGES.map((stage, index) => (
                <li key={stage.id} data-included={stages.includes(stage.id)}>
                  <span className="reference-workflow-step-number">{index + 1}</span>
                  <span className="reference-workflow-stage-copy">
                    <strong>{stage.title}</strong>
                    <span>{stage.detail}</span>
                  </span>
                  <button
                    type="button"
                    data-reference-workflow-toggle={stage.id}
                    aria-label={`${stage.required ? '保留' : '选择'}${stage.title}`}
                    aria-pressed={stages.includes(stage.id)}
                    disabled={disabled || stage.required}
                    onClick={() => {
                      changeStages(toggleReferenceWorkflowStage(stages, stage.id));
                    }}
                  >
                    {stage.required ? '保留' : stages.includes(stage.id) ? '已选' : '加入'}
                  </button>
                </li>
              ))}
            </ol>
          </section>
        </div>
        <aside
          className="reference-workflow-preview"
          aria-labelledby="reference-workflow-preview-title"
        >
          <div className="reference-workflow-preview-title">
            <WorkbenchIcon name="plan" />
            <h2 id="reference-workflow-preview-title">你的创作流程</h2>
          </div>
          {props.progress ? (
            <ReferenceWorkflowProgress
              key={`${props.projectId}:${props.progress.chapterId ?? ''}`}
              {...props}
              {...props.progress}
              stages={confirmedStages}
              disabled={dirty || saving || props.pending}
            />
          ) : (
            <ol>
              {selected.map((stage, index) => (
                <li key={stage.id}>
                  <span>{index + 1}</span>
                  <WorkbenchIcon name={stage.icon} />
                  <strong>{stage.title}</strong>
                </li>
              ))}
            </ol>
          )}
          {!props.progress ? <p>完成复盘后，再选择版本导出。</p> : null}
          {!dirty && !saving && !props.progress ? (
            <div className="reference-workflow-launch">
              {selected.map((stage) => {
                const skill: ReferenceSkill = {
                  id: stage.id,
                  title: stage.title,
                  description: stage.detail,
                  category: 'planning',
                  icon: stage.icon,
                  readOnlyAvailable: stage.id !== 'writing',
                  ...(stage.id === 'writing' ? { taskType: 'chapter' as const } : {}),
                  action: stage.action,
                };
                const availability = referenceSkillAvailability(skill, props);
                return (
                  <button
                    type="button"
                    key={stage.id}
                    disabled={availability === 'read-only' || availability === 'busy'}
                    data-reference-workflow-open={stage.id}
                    onClick={() => openReferenceSkill(skill, props, props)}
                  >
                    {availability === 'model' ? '连接模型' : `进入${stage.title}`}
                    <WorkbenchIcon name="chevron" />
                  </button>
                );
              })}
            </div>
          ) : dirty || saving ? (
            <p className="reference-workflow-draft-notice">保存后即可按此流程打开工具。</p>
          ) : null}
        </aside>
      </div>
      <footer className="reference-workflow-actions">
        <div>
          <span>{dirty ? '有未保存的调整' : persisted ? '当前流程已保存' : '使用默认流程'}</span>
          <p role="status" aria-live="polite">
            {notice}
          </p>
        </div>
        <div className="reference-workflow-buttons">
          <button
            type="button"
            disabled={disabled || !dirty}
            onClick={() => {
              changeStages(confirmedStages);
            }}
          >
            撤销调整
          </button>
          <button
            type="button"
            className="primary-button"
            data-reference-workflow-save={true}
            disabled={disabled || !dirty}
            onClick={() => {
              void save();
            }}
          >
            {saving ? '保存中…' : '保存流程'}
          </button>
        </div>
      </footer>
    </section>
  );
}
