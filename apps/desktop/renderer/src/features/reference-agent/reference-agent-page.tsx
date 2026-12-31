import type { ProjectWorkspaceSummary, ProviderSummary, TaskSnapshot } from '@worldforge/contracts';

import { WorkbenchIcon } from '../../components/workbench-icon.js';
import type { AiReadiness } from '../../runtime/ai-readiness.js';
import type { CapabilityMatrix } from '../../runtime/capability-matrix.js';
import { buildReferenceAgentRoles, type ReferenceAgentRoleId } from './reference-agent-model.js';

export interface ReferenceAgentPageProps {
  readonly project: ProjectWorkspaceSummary | null;
  readonly providers: readonly ProviderSummary[];
  readonly tasks: readonly TaskSnapshot[];
  readonly aiReadiness: AiReadiness;
  readonly capabilities: CapabilityMatrix;
  readonly onNavigate: (target: 'projects' | 'tasks' | 'skills') => void;
  readonly onOpenRole: (role: ReferenceAgentRoleId) => void;
  readonly onOpenProviders: () => void;
}

export function ReferenceAgentPage(props: ReferenceAgentPageProps) {
  const roles = buildReferenceAgentRoles(props);
  const activeCount = props.tasks.filter(
    (task) =>
      props.project !== null &&
      task.projectId === props.project.projectId &&
      (task.status === 'running' || task.status === 'queued'),
  ).length;
  const verifiedProvider =
    props.aiReadiness.status === 'ready'
      ? props.providers.find((provider) => provider.id === props.aiReadiness.providerId)
      : undefined;

  return (
    <section
      className="reference-agent-page"
      aria-labelledby="reference-agent-heading"
      data-reference-agent-page
    >
      <header className="reference-agent-heading" data-study-banner>
        <div>
          <span className="reference-agent-eyebrow">作者导演 · 分工协作</span>
          <h1 id="reference-agent-heading">AI Agent 团队</h1>
          <p>{props.project?.name ?? '打开项目，开始创作'}</p>
        </div>
      </header>
      <div className="reference-agent-connection" aria-label="智能连接">
        <div>
          <strong>
            {verifiedProvider
              ? '连接已验证'
              : props.providers.length > 0
                ? '连接待验证'
                : '尚未连接模型'}
          </strong>
          <span>
            {verifiedProvider?.name ??
              (props.providers.length > 0
                ? `已配置 ${props.providers.length} 个连接`
                : '规划、检查与版本管理可离线使用')}
          </span>
        </div>
        <button className="quiet-button" type="button" onClick={() => props.onNavigate('tasks')}>
          <WorkbenchIcon name="tasks" />
          任务队列{activeCount > 0 ? ` · ${activeCount}` : ''}
        </button>
        <button className="quiet-button" type="button" onClick={props.onOpenProviders}>
          {props.providers.length > 0 ? '连接设置' : '配置连接'}
          <WorkbenchIcon name="chevron" />
        </button>
      </div>
      {!props.project && (
        <div className="reference-agent-project-prompt">
          <span>先选择一部作品</span>
          <button
            className="primary-button"
            type="button"
            onClick={() => props.onNavigate('projects')}
          >
            打开创作项目
          </button>
        </div>
      )}
      <div className="reference-agent-grid">
        {roles.map((role) => (
          <article
            className="reference-agent-role"
            data-role={role.id}
            data-tone={role.tone}
            key={role.id}
          >
            <div className="reference-agent-role__head">
              <span className="reference-agent-emblem">
                <WorkbenchIcon name={role.icon} />
              </span>
              <div>
                <span className="reference-agent-role__english">{role.englishName}</span>
                <h2>{role.name}</h2>
              </div>
              <span className="reference-agent-status" data-status={role.status}>
                {role.statusLabel}
              </span>
            </div>
            <p>{role.summary}</p>
            <button
              className="quiet-button"
              type="button"
              disabled={!role.entryEnabled}
              onClick={() => props.onOpenRole(role.id)}
            >
              {role.entryLabel}
              <WorkbenchIcon name="arrow" />
            </button>
          </article>
        ))}
      </div>
      <footer className="reference-agent-footer">
        <span>
          <WorkbenchIcon name="shield" />
          建议稿由你审阅采用
        </span>
        <button className="quiet-button" type="button" onClick={() => props.onNavigate('skills')}>
          查看技能
          <WorkbenchIcon name="chevron" />
        </button>
      </footer>
    </section>
  );
}
