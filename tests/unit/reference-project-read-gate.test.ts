import { describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { CoreStatus, ProjectWorkspaceSummary } from '@worldforge/contracts';

import {
  ReferenceProjectReadGate,
  type ReferenceProjectReadGateProps,
} from '../../apps/desktop/renderer/src/app/reference-project-read-gate.js';
import { deriveCapabilityMatrix } from '../../apps/desktop/renderer/src/runtime/capability-matrix.js';

const project: ProjectWorkspaceSummary = {
  projectId: '11111111-1111-4111-8111-111111111111',
  name: '雾港纪事',
  channel: '悬疑',
  workspacePath: '/works/fog',
  schemaVersion: 1,
  databaseMode: 'read-write',
  compatibility: 'current',
  readOnlyReason: null,
  createdAt: '2026-12-30T08:00:00.000Z',
};
const healthy: CoreStatus = {
  status: 'healthy',
  pid: 12345,
  restartCount: 0,
  lastErrorCode: null,
  diagnosticId: null,
};

function input(
  active: ProjectWorkspaceSummary | null,
  coreStatus: CoreStatus | null = healthy,
): ReferenceProjectReadGateProps {
  return {
    project: active,
    capabilities: deriveCapabilityMatrix({
      hydrated: true,
      coreStatus,
      project: active,
      providerCount: 0,
      verifiedProviderCount: 0,
    }),
    pending: false,
    onOpenRecovery: vi.fn(),
    onOpenSettings: vi.fn(),
    children: vi.fn(() => 'actual-resource-page'),
  };
}

interface Props extends Record<string, unknown> {
  readonly children?: unknown;
}
function elements(node: unknown): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Props>;
  return [element, ...elements(element.props.children)];
}
function action(root: unknown): Props {
  const button = elements(root).find((element) => element.type === 'button');
  if (!button) throw new Error('EXPECTED_GATE_ACTION');
  return button.props;
}

function click(props: Props): void {
  if (typeof props.onClick !== 'function') throw new Error('EXPECTED_GATE_CALLBACK');
  props.onClick();
}

describe('reference resource project-read gate', () => {
  it('keeps the real empty-project chooser and normal project content available', () => {
    for (const active of [null, project]) {
      const props = input(active);
      expect(ReferenceProjectReadGate(props)).toBe('actual-resource-page');
      expect(props.children).toHaveBeenCalledOnce();
    }
  });

  it('keeps compatible read-only resources visible without enabling writes', () => {
    const props = input({ ...project, databaseMode: 'read-only' });
    expect(props.capabilities.project.projectReadable).toBe(true);
    expect(props.capabilities.project.projectWritable).toBe(false);
    expect(ReferenceProjectReadGate(props)).toBe('actual-resource-page');
  });

  it.each(['integrity-failed', 'migration-failed', 'checksum-mismatch'] as const)(
    'never mounts %s project readers and offers the existing recovery flow',
    (reason) => {
      const props = input({
        ...project,
        databaseMode: 'read-only',
        compatibility: reason,
        readOnlyReason: reason,
      });
      const button = action(ReferenceProjectReadGate(props));
      expect(props.children).not.toHaveBeenCalled();
      expect(button.children).toBe('恢复作品');
      expect(button.disabled).toBe(false);
      click(button);
      expect(props.onOpenRecovery).toHaveBeenCalledOnce();
      expect(props.onOpenSettings).not.toHaveBeenCalled();
    },
  );

  it.each(['crashed', 'stopped', 'starting', 'degraded'] as const)(
    'does not access resources when the local service is %s',
    (status) => {
      const props = input(project, { ...healthy, status });
      const button = action(ReferenceProjectReadGate(props));
      expect(props.children).not.toHaveBeenCalled();
      expect(button.children).toBe('检查连接');
      click(button);
      expect(props.onOpenSettings).toHaveBeenCalledOnce();
      expect(props.onOpenRecovery).not.toHaveBeenCalled();
    },
  );

  it('disables the recovery/settings action while another operation is pending', () => {
    const props = { ...input(project, null), pending: true };
    expect(action(ReferenceProjectReadGate(props)).disabled).toBe(true);
    expect(props.children).not.toHaveBeenCalled();
  });
});
