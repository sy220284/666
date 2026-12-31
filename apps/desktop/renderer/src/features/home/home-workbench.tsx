import type { RefObject } from 'react';
import { HomeGlyph, type HomeGlyphName } from './home-glyph.js';
import { WorkbenchIcon, type WorkbenchIconName } from '../../components/workbench-icon.js';
import type { ProjectWorkspaceSummary } from '@worldforge/contracts';
import type { ProjectCapabilities } from '../../runtime/capability-matrix.js';
import type { PrimaryNavigationId } from '../../shell/app-shell-model.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';
import type { SettingsBasicSectionId } from '../../shell/settings-navigation-model.js';

export type HomeReferenceDestination =
  | 'projects'
  | 'agents'
  | 'skills'
  | 'materials'
  | 'knowledge'
  | 'tasks'
  | 'workflow'
  | 'inspiration'
  | 'settings-management'
  | 'characters'
  | 'scenes'
  | 'plot'
  | 'style'
  | 'style-transfer'
  | 'evaluation';
export type HomeWorkflowStage = 'inspiration' | 'planning' | 'writing' | 'review' | 'delivery';

export interface HomeReferenceAgentRole {
  readonly id: string;
  readonly englishName: string;
  readonly name: string;
  readonly summary: string;
  readonly icon: WorkbenchIconName;
  readonly tone: string;
  readonly statusLabel: string;
  readonly activeCount: number;
  readonly entryEnabled: boolean;
}

interface HomeWorkbenchProps {
  readonly activeProject: ProjectWorkspaceSummary | null;
  readonly projectCapabilities: ProjectCapabilities;
  readonly pendingKey: string | null;
  readonly providerAvailable: boolean;
  readonly activeTaskCount: number;
  readonly referenceWorkflowStages?: readonly HomeWorkflowStage[];
  readonly referenceAgentRoles?: readonly HomeReferenceAgentRole[];
  readonly onReferenceNavigate?: (target: HomeReferenceDestination) => void;
  readonly onNavigate: (navigation: PrimaryNavigationId, section?: SettingsBasicSectionId) => void;
  readonly onContinue: () => void;
  readonly onWritingAction?: (target: AuthorNavigationTarget) => void;
  readonly onOpenRecovery: () => void;
  readonly onOpenDelivery?: () => void;
  readonly onOpenResource?: (route: 'research' | 'journal') => void;
}

export function HomeWorkflow(props: HomeWorkbenchProps) {
  const project = props.projectCapabilities;
  const steps: readonly {
    id: HomeWorkflowStage;
    icon: WorkbenchIconName;
    title: string;
    detail: string;
    available: boolean;
    run: () => void;
  }[] = [
    {
      id: 'inspiration',
      icon: 'lightbulb',
      title: '创世构思',
      detail: '世界观 / 题材 / 设定',
      available:
        project.projectReadable && Boolean(props.onReferenceNavigate || props.onOpenResource),
      run: () =>
        props.onReferenceNavigate
          ? props.onReferenceNavigate('inspiration')
          : props.onOpenResource?.('research'),
    },
    {
      id: 'planning',
      icon: 'plan',
      title: '定纲规划',
      detail: '大纲 / 细纲 / 伏笔',
      available: project.structureReadable,
      run: () => props.onNavigate('planning'),
    },
    {
      id: 'writing',
      icon: 'write',
      title: '逐章生成',
      detail: '骨架 / 扩写 / 润色',
      available: project.draftReadable,
      run: () => {
        if (!props.providerAvailable) {
          props.onNavigate('settings', 'providers');
        } else if (props.onWritingAction && props.activeProject && project.draftWritable) {
          props.onWritingAction({
            type: 'writing-action',
            projectId: props.activeProject.projectId,
            generationMode: 'chapter',
          });
        } else props.onContinue();
      },
    },
    {
      id: 'review',
      icon: 'search',
      title: '内容复盘',
      detail: '逻辑 / 连贯 / 优化',
      available: project.projectReadable,
      run: () => props.onNavigate('checks'),
    },
    {
      id: 'delivery',
      icon: 'canon',
      title: '成稿输出',
      detail: '发布 / 存档 / 衍生',
      available: project.exportAvailable && Boolean(props.onOpenDelivery),
      run: () => props.onOpenDelivery?.(),
    },
  ];
  const hasProject = Boolean(props.activeProject);
  // Local workflow preferences only narrow optional steps; safety review and export remain visible.
  const visibleSteps = steps.filter(
    (step) =>
      !props.referenceWorkflowStages ||
      props.referenceWorkflowStages.includes(step.id) ||
      step.id === 'review' ||
      step.id === 'delivery',
  );
  return (
    <section className="home-workflow reference-panel" aria-labelledby="home-workflow-title">
      <header className="home-section-heading">
        <h2 id="home-workflow-title">
          <HomeGlyph name="feather" />
          创作流程
        </h2>
        <p>完整的创作工作流，结构化产出高质量作品</p>
        <button
          type="button"
          className="home-custom-workflow"
          data-home-custom-workflow
          disabled={!props.onReferenceNavigate || Boolean(props.pendingKey)}
          onClick={() => props.onReferenceNavigate?.('workflow')}
        >
          <WorkbenchIcon name="settings" />
          自定义流程
        </button>
      </header>
      <ol className="home-workflow__steps">
        {visibleSteps.map((step) => {
          const available = hasProject && step.available;
          return (
            <li key={step.id} data-workflow-tone={step.id}>
              <button
                data-home-workflow={step.id}
                disabled={!available || Boolean(props.pendingKey)}
                title={
                  !hasProject
                    ? '请先新建或打开作品'
                    : !step.available
                      ? '当前作品暂不可用'
                      : undefined
                }
                type="button"
                onClick={step.run}
              >
                <span className="home-workflow__label">
                  {step.id === 'planning' ? (
                    <HomeGlyph name="layers" />
                  ) : step.id === 'writing' ? (
                    <HomeGlyph name="feather" />
                  ) : (
                    <WorkbenchIcon name={step.icon} />
                  )}
                  <strong>{step.title}</strong>
                </span>
                <span className="home-workflow__detail">{step.detail}</span>
              </button>
              <span className="home-workflow__connector" aria-hidden="true">
                »
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const FALLBACK_ROLES: readonly HomeReferenceAgentRole[] = [
  {
    id: 'assembler',
    englishName: 'Assembler',
    name: '组装者',
    summary: '统筹规划 · 任务分解',
    icon: 'plan',
    tone: 'gold',
    statusLabel: '查看',
    activeCount: 0,
    entryEnabled: true,
  },
  {
    id: 'writer',
    englishName: 'Writer',
    name: '执笔者',
    summary: '内容生成 · 风格驱动',
    icon: 'write',
    tone: 'red',
    statusLabel: '查看',
    activeCount: 0,
    entryEnabled: true,
  },
  {
    id: 'auditor',
    englishName: 'Auditor',
    name: '审核者',
    summary: '逻辑校验 · 质量评估',
    icon: 'shield',
    tone: 'gold',
    statusLabel: '查看',
    activeCount: 0,
    entryEnabled: true,
  },
  {
    id: 'merger',
    englishName: 'Merger',
    name: '合并者',
    summary: '内容整合 · 冲突处理',
    icon: 'research',
    tone: 'gold',
    statusLabel: '查看',
    activeCount: 0,
    entryEnabled: true,
  },
  {
    id: 'tracker',
    englishName: 'Tracker',
    name: '追踪者',
    summary: '进度管理 · 版本追溯',
    icon: 'tasks',
    tone: 'gold',
    statusLabel: '查看',
    activeCount: 0,
    entryEnabled: true,
  },
  {
    id: 'cleaner',
    englishName: 'Cleaner',
    name: '清理者',
    summary: '冗余清理 · 设定对齐',
    icon: 'sparkle',
    tone: 'gold',
    statusLabel: '查看',
    activeCount: 0,
    entryEnabled: true,
  },
];

export function HomeCreativeTools(props: HomeWorkbenchProps) {
  return (
    <aside className="home-creative-tools reference-panel" aria-labelledby="home-assistant-title">
      <header className="home-section-heading">
        <h2 id="home-assistant-title">
          <HomeGlyph name="team" />
          AI Agent 团队
        </h2>
        <button
          type="button"
          className="home-agent-more"
          aria-label="查看 AI Agent 团队"
          disabled={!props.onReferenceNavigate || Boolean(props.pendingKey)}
          onClick={() => props.onReferenceNavigate?.('agents')}
        >
          <WorkbenchIcon name="chevron" />
        </button>
      </header>
      <ul className="home-agent-list">
        {(props.referenceAgentRoles ?? FALLBACK_ROLES).map((role) => (
          <li key={role.id}>
            <button
              type="button"
              data-home-agent={role.id}
              disabled={
                !props.onReferenceNavigate || !role.entryEnabled || Boolean(props.pendingKey)
              }
              onClick={() => props.onReferenceNavigate?.('agents')}
            >
              <span className="home-agent-seal" data-tone={role.tone}>
                {role.id === 'assembler' ? (
                  <HomeGlyph name="layers" />
                ) : role.id === 'writer' ? (
                  <HomeGlyph name="feather" />
                ) : role.id === 'merger' ? (
                  <HomeGlyph name="network" />
                ) : role.id === 'tracker' ? (
                  <HomeGlyph name="bars" />
                ) : role.id === 'cleaner' ? (
                  <HomeGlyph name="broom" />
                ) : (
                  <WorkbenchIcon name={role.icon} />
                )}
              </span>
              <span className="home-agent-copy">
                <strong>
                  {role.englishName} <span>{role.name}</span>
                </strong>
                <small>{role.summary}</small>
              </span>
              <span className="home-agent-status" data-active={role.activeCount > 0}>
                <i aria-hidden="true" />
                {role.statusLabel}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}

export function HomeQuickEntries(
  props: HomeWorkbenchProps & {
    readonly onCreateProject: () => void;
    readonly createTrigger: RefObject<HTMLButtonElement | null>;
  },
) {
  const available = Boolean(props.activeProject) && props.projectCapabilities.projectReadable;
  const entries: readonly {
    target: HomeReferenceDestination;
    label: string;
    icon: HomeGlyphName;
    tone: string;
    available: boolean;
    legacy: () => void;
  }[] = [
    {
      target: 'inspiration',
      label: '灵感记录',
      icon: 'feather',
      tone: 'red',
      available: available && Boolean(props.onOpenResource),
      legacy: () => props.onOpenResource?.('research'),
    },
    {
      target: 'settings-management',
      label: '设定管理',
      icon: 'network',
      tone: 'gold',
      available: available && props.projectCapabilities.canonReadable,
      legacy: () => props.onNavigate('canon'),
    },
    {
      target: 'characters',
      label: '角色库',
      icon: 'layers',
      tone: 'olive',
      available: available && props.projectCapabilities.canonReadable,
      legacy: () => props.onNavigate('canon'),
    },
    {
      target: 'scenes',
      label: '场景库',
      icon: 'flower',
      tone: 'bronze',
      available: available && props.projectCapabilities.structureReadable,
      legacy: () => props.onNavigate('planning'),
    },
    {
      target: 'plot',
      label: '剧情结构',
      icon: 'film',
      tone: 'gold',
      available: available && props.projectCapabilities.structureReadable,
      legacy: () => props.onNavigate('planning'),
    },
    {
      target: 'style',
      label: '文风管理',
      icon: 'fan',
      tone: 'red',
      available,
      legacy: () => props.onNavigate('settings', 'longform'),
    },
    {
      target: 'style-transfer',
      label: '风格迁移',
      icon: 'waves',
      tone: 'olive',
      available: available && props.projectCapabilities.draftReadable,
      legacy: props.onContinue,
    },
    {
      target: 'evaluation',
      label: '作品评估',
      icon: 'star',
      tone: 'gold',
      available,
      legacy: () => props.onNavigate('checks'),
    },
  ];
  return (
    <section className="home-quick-entries reference-panel" aria-labelledby="home-quick-title">
      <h2 id="home-quick-title">
        <HomeGlyph name="bolt" />
        快速入口
      </h2>
      <div className="home-quick-entries__body">
        <div className="home-quick-entries__list">
          {entries.map((item) => (
            <button
              key={item.target}
              type="button"
              data-home-quick-entry={item.target}
              disabled={
                (!props.onReferenceNavigate && !item.available) || Boolean(props.pendingKey)
              }
              title={
                !props.onReferenceNavigate && !item.available ? '请先新建或打开作品' : undefined
              }
              onClick={() =>
                props.onReferenceNavigate ? props.onReferenceNavigate(item.target) : item.legacy()
              }
            >
              <span data-tone={item.tone}>
                <HomeGlyph name={item.icon} />
              </span>
              <strong>{item.label}</strong>
            </button>
          ))}
        </div>
        <button
          className="home-create-reference"
          data-create-project
          data-react-create-project
          ref={props.createTrigger}
          type="button"
          disabled={Boolean(props.activeProject) || Boolean(props.pendingKey)}
          title={props.activeProject ? '请先关闭当前作品，再新建作品' : undefined}
          onClick={props.onCreateProject}
        >
          <HomeGlyph name="feather" />
          <span>新建创作</span>
          <WorkbenchIcon name="chevron" />
        </button>
      </div>
    </section>
  );
}

/** Secondary project tools remain reachable without competing with the reference's eight entries. */
export function HomeProjectUtilities(props: HomeWorkbenchProps) {
  const readable = Boolean(props.activeProject) && props.projectCapabilities.projectReadable;
  return (
    <nav className="home-project-utilities" aria-label="作品工具">
      <button
        type="button"
        data-home-shortcut="canon"
        disabled={
          !readable || !props.projectCapabilities.canonReadable || Boolean(props.pendingKey)
        }
        onClick={() => props.onNavigate('canon')}
      >
        人物与世界
      </button>
      <button
        type="button"
        data-home-shortcut="research"
        disabled={!readable || !props.onOpenResource || Boolean(props.pendingKey)}
        onClick={() => props.onOpenResource?.('research')}
      >
        灵感与素材
      </button>
      <button
        type="button"
        data-home-shortcut="journal"
        disabled={!readable || !props.onOpenResource || Boolean(props.pendingKey)}
        onClick={() => props.onOpenResource?.('journal')}
      >
        创作日志
      </button>
      <button
        type="button"
        data-home-shortcut="recovery"
        disabled={
          !props.activeProject ||
          !(
            props.projectCapabilities.restoreAvailable || props.projectCapabilities.exportAvailable
          ) ||
          Boolean(props.pendingKey)
        }
        onClick={props.onOpenRecovery}
      >
        恢复中心
      </button>
      <button
        type="button"
        data-home-model-action
        disabled={Boolean(props.pendingKey)}
        onClick={() => props.onNavigate('settings', 'providers')}
      >
        {props.providerAvailable ? '管理智能连接' : '配置智能连接'}
      </button>
    </nav>
  );
}
