import { WorkbenchIcon, type WorkbenchIconName } from '../../components/workbench-icon.js';
import type { ProjectWorkspaceSummary } from '@worldforge/contracts';
import type { ProjectCapabilities } from '../../runtime/capability-matrix.js';
import type { PrimaryNavigationId } from '../../shell/app-shell-model.js';
import type { SettingsBasicSectionId } from '../../shell/settings-navigation-model.js';

interface HomeWorkbenchProps {
  readonly activeProject: ProjectWorkspaceSummary | null;
  readonly projectCapabilities: ProjectCapabilities;
  readonly pendingKey: string | null;
  readonly providerAvailable: boolean;
  readonly activeTaskCount: number;
  readonly onNavigate: (navigation: PrimaryNavigationId, section?: SettingsBasicSectionId) => void;
  readonly onContinue: () => void;
  readonly onOpenRecovery: () => void;
  readonly onOpenDelivery?: () => void;
  readonly onOpenResource?: (route: 'research' | 'journal') => void;
}

type WorkflowId = 'inspiration' | 'planning' | 'writing' | 'review' | 'delivery';

export function HomeWorkflow(props: HomeWorkbenchProps) {
  const project = props.projectCapabilities;
  const steps: readonly {
    id: WorkflowId;
    icon: WorkbenchIconName;
    title: string;
    detail: string;
    available: boolean;
    run: () => void;
  }[] = [
    {
      id: 'inspiration',
      icon: 'lightbulb',
      title: '构思',
      detail: '收集灵感与素材',
      available: project.projectReadable && Boolean(props.onOpenResource),
      run: () => props.onOpenResource?.('research'),
    },
    {
      id: 'planning',
      icon: 'plan',
      title: '规划',
      detail: '理清大纲与场景',
      available: project.structureReadable,
      run: () => props.onNavigate('planning'),
    },
    {
      id: 'writing',
      icon: 'write',
      title: '写作',
      detail: '正文与智能建议稿',
      available: project.draftReadable,
      run: props.onContinue,
    },
    {
      id: 'review',
      icon: 'check',
      title: '复盘',
      detail: '检查与修改正文',
      available: project.projectReadable,
      run: () => props.onNavigate('checks'),
    },
    {
      id: 'delivery',
      icon: 'export',
      title: '输出',
      detail: '导出已确认的作品',
      available: project.exportAvailable && Boolean(props.onOpenDelivery),
      run: () => props.onOpenDelivery?.(),
    },
  ];
  const hasProject = Boolean(props.activeProject);
  return (
    <section className="home-workflow" aria-labelledby="home-workflow-title">
      <header className="home-section-heading">
        <div>
          <span className="home-section-kicker">从一个念头，到一个世界</span>
          <h2 id="home-workflow-title">创作流程</h2>
        </div>
        <p>
          {hasProject ? '按需要进入任一步，不必按顺序完成。' : '新建或打开作品，即可进入创作流程。'}
        </p>
      </header>
      <ol className="home-workflow__steps">
        {steps.map((step, index) => {
          const available = hasProject && step.available;
          const reason = !hasProject
            ? '请先新建或打开一部作品'
            : !step.available
              ? '当前作品处于保护状态，此功能暂不可用'
              : undefined;
          return (
            <li key={step.id}>
              <button
                data-home-workflow={step.id}
                disabled={!available || Boolean(props.pendingKey)}
                title={reason}
                type="button"
                onClick={step.run}
              >
                <span className="home-workflow__number">0{index + 1}</span>
                <WorkbenchIcon name={step.icon} />
                <strong>{step.title}</strong>
                <span className="home-workflow__detail">{step.detail}</span>
                <WorkbenchIcon className="home-workflow__arrow" name="chevron" />
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function HomeCreativeTools(props: HomeWorkbenchProps) {
  const available = Boolean(props.activeProject) && props.projectCapabilities.projectReadable;
  const shortcuts: readonly {
    id: 'canon' | 'research' | 'journal' | 'recovery';
    title: string;
    description: string;
    icon: WorkbenchIconName;
    available: boolean;
    run: () => void;
  }[] = [
    {
      id: 'canon',
      title: '人物与世界',
      description: '让故事设定前后一致',
      icon: 'canon',
      available: available && props.projectCapabilities.canonReadable,
      run: () => props.onNavigate('canon'),
    },
    {
      id: 'research',
      title: '灵感与素材',
      description: '安放零散的创作念头',
      icon: 'lightbulb',
      available: available && Boolean(props.onOpenResource),
      run: () => props.onOpenResource?.('research'),
    },
    {
      id: 'journal',
      title: '创作日志',
      description: '记录进展，回看写作',
      icon: 'book',
      available: available && Boolean(props.onOpenResource),
      run: () => props.onOpenResource?.('journal'),
    },
    {
      id: 'recovery',
      title: '恢复中心',
      description: '查看备份与恢复点',
      icon: 'history',
      available:
        Boolean(props.activeProject) &&
        (props.projectCapabilities.restoreAvailable || props.projectCapabilities.exportAvailable),
      run: props.onOpenRecovery,
    },
  ];
  return (
    <aside className="home-creative-tools" aria-label="创作辅助">
      <section className="home-assistant-panel" aria-labelledby="home-assistant-title">
        <header className="home-section-heading">
          <div>
            <span className="home-section-kicker">辅助执笔，由你定稿</span>
            <h2 id="home-assistant-title">智能创作</h2>
          </div>
          <span className="home-icon-seal">
            <WorkbenchIcon name="sparkle" />
          </span>
        </header>
        <p className="home-connection-state" data-ready={props.providerAvailable}>
          <span aria-hidden="true" />
          {props.providerAvailable ? '智能连接已就绪' : '尚未就绪'}
        </p>
        <p>
          {props.providerAvailable
            ? '进入写作，按章节生成或改写建议稿。采用哪些内容，由你决定。'
            : '可先独立写作；配置并验证智能连接后，再使用生成与改写。'}
        </p>
        <button
          className="quiet-button home-assistant-panel__action"
          data-home-model-action
          disabled={Boolean(props.pendingKey)}
          type="button"
          onClick={() => props.onNavigate('settings', 'providers')}
        >
          {props.providerAvailable ? '管理智能连接' : '配置智能连接'}
          <WorkbenchIcon name="arrow" />
        </button>
        <div className="home-task-summary">
          <WorkbenchIcon name="tasks" />
          <span>
            {props.activeTaskCount > 0
              ? `当前活动任务 ${props.activeTaskCount} 项`
              : '当前没有活动任务'}
          </span>
        </div>
      </section>
      <section className="home-shortcuts" aria-labelledby="home-shortcut-title">
        <h2 id="home-shortcut-title">创作工具</h2>
        <div>
          {shortcuts.map((shortcut) => (
            <button
              data-home-shortcut={shortcut.id}
              disabled={!shortcut.available || Boolean(props.pendingKey)}
              key={shortcut.id}
              title={
                !shortcut.available
                  ? props.activeProject
                    ? '当前作品处于保护状态，此功能暂不可用'
                    : '请先新建或打开一部作品'
                  : undefined
              }
              type="button"
              onClick={shortcut.run}
            >
              <WorkbenchIcon name={shortcut.icon} />
              <span>
                <strong>{shortcut.title}</strong>
                <small>{shortcut.description}</small>
              </span>
              <WorkbenchIcon name="chevron" />
            </button>
          ))}
        </div>
      </section>
      <p className="home-local-note">
        <WorkbenchIcon name="shield" />
        <span>
          作品保存在本机
          <br />
          随时备份，自由创作
        </span>
      </p>
    </aside>
  );
}
