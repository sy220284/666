import type { ReactNode } from 'react';

import type { ProjectWorkspaceSummary, ProviderSummary } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { WorkbenchIcon } from '../../components/workbench-icon.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';
import {
  referenceAuthorEntries,
  type ReferenceAssetsDestination,
} from './reference-assets-model.js';

export interface ReferenceAssetsPageProps {
  readonly bridge: RendererBridgeAdapter;
  readonly project: ProjectWorkspaceSummary | null;
  readonly providers: readonly ProviderSummary[];
  readonly selectedEntityId?: string | null;
  readonly selectedChapterId?: string | null;
  readonly selectedNoteId?: string | null;
  readonly navigationQuery?: string | null;
  readonly onNavigate: (target: AuthorNavigationTarget) => void;
  readonly onNavigateReference: (destination: ReferenceAssetsDestination) => void;
  readonly onOpenProjects: () => void;
  readonly onReturn: () => void;
}

export function ReferenceAssetsFrame({
  title,
  description,
  destination,
  project,
  onNavigateReference,
  onOpenProjects,
  children,
}: Pick<ReferenceAssetsPageProps, 'project' | 'onNavigateReference' | 'onOpenProjects'> & {
  readonly title: string;
  readonly description: string;
  readonly destination: ReferenceAssetsDestination;
  readonly children: ReactNode;
}) {
  return (
    <section className="reference-assets-page" data-reference-assets-page={destination}>
      <header className="reference-assets-heading" data-study-banner>
        <div>
          <p className="eyebrow">{project?.name ?? '创世工坊'}</p>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        {project?.databaseMode !== 'read-write' && project ? (
          <span className="status-badge">只读</span>
        ) : null}
      </header>
      <nav className="reference-assets-navigation" aria-label="创作资源入口">
        {referenceAuthorEntries.map((entry) => (
          <button
            key={entry.id}
            type="button"
            data-reference-author-entry={entry.id}
            aria-current={destination === entry.id ? 'page' : undefined}
            onClick={() => onNavigateReference(entry.id)}
          >
            <WorkbenchIcon name={entry.icon} />
            <span>{entry.label}</span>
          </button>
        ))}
      </nav>
      {project ? (
        <div className="reference-assets-content">{children}</div>
      ) : (
        <section className="reference-assets-empty">
          <WorkbenchIcon name="book" />
          <h2>先打开一部作品</h2>
          <p>素材、设定与文风都保存在各自的作品里。</p>
          <button className="primary-button" type="button" onClick={onOpenProjects}>
            选择作品
          </button>
        </section>
      )}
    </section>
  );
}

export { ResourceFeedback as ReferenceResourceFeedback } from '../../components/resource-feedback.js';
