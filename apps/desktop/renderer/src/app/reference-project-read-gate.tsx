import type { ReactNode } from 'react';
import type { ProjectWorkspaceSummary } from '@worldforge/contracts';

import type { CapabilityMatrix } from '../runtime/capability-matrix.js';

export interface ReferenceProjectReadGateProps {
  readonly project: ProjectWorkspaceSummary | null;
  readonly capabilities: CapabilityMatrix;
  readonly pending: boolean;
  readonly onOpenRecovery: () => void;
  readonly onOpenSettings: () => void;
  readonly children: () => ReactNode;
}

/** Keep unreadable project resources unmounted; ordinary read-only projects remain readable. */
export function ReferenceProjectReadGate(props: ReferenceProjectReadGateProps) {
  if (!props.project || props.capabilities.project.projectReadable) return props.children();

  const recoveryAvailable =
    props.capabilities.application.coreAvailable && props.capabilities.project.restoreAvailable;
  const title = recoveryAvailable
    ? '作品需要恢复'
    : props.capabilities.application.coreAvailable
      ? '暂时无法读取作品'
      : '作品连接已中断';
  return (
    <section
      className="feature-card"
      data-reference-project-read-gate
      aria-labelledby="reference-project-read-heading"
    >
      <div className="feature-card__heading">
        <div>
          <h1 id="reference-project-read-heading">{title}</h1>
          <p>{props.project.name}</p>
        </div>
        <button
          className="primary-button"
          type="button"
          disabled={
            props.pending ||
            (!recoveryAvailable && !props.capabilities.application.settingsAvailable)
          }
          onClick={recoveryAvailable ? props.onOpenRecovery : props.onOpenSettings}
        >
          {recoveryAvailable ? '恢复作品' : '检查连接'}
        </button>
      </div>
    </section>
  );
}
