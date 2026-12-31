import { describe, expect, it, vi } from 'vitest';
import { PlanningWorkbench } from '../../apps/desktop/renderer/src/features/planning/planning-workbench.js';
import type { ComponentProps, ReactElement } from 'react';

import {
  ReferenceProjectReadGate,
  type ReferenceProjectReadGateProps,
} from '../../apps/desktop/renderer/src/app/reference-project-read-gate.js';
import {
  ReferenceWorkflowPage,
  ReferenceSkillsPage,
  type ReferenceSkillsPageProps,
} from '../../apps/desktop/renderer/src/features/reference-skills/reference-skills-page.js';
import {
  createAppShellPagesFixture,
  createShellProjectFixture,
  renderAppShellPagesFixture,
} from '../testkit/app-shell-pages-fixture.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

interface ElementProps extends Record<string, unknown> {
  readonly children?: unknown;
}
function elements(node: unknown): ReactElement<ElementProps>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<ElementProps>;
  return [element, ...elements(element.props.children)];
}

async function flush(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
}

describe('reference shell readiness and safe destinations', () => {
  for (const route of ['materials', 'knowledge', 'workflow'] as const) {
    it(`${route} routes through the project-read gate and advanced connection settings`, () => {
      const input = createAppShellPagesFixture({
        route,
        activeProject: createShellProjectFixture(),
        coreStatus: null,
      });
      const gate = elements(renderAppShellPagesFixture(input)).find(
        (element) => element.type === ReferenceProjectReadGate,
      );
      expect(gate).toBeDefined();
      const props = contractInput<ReferenceProjectReadGateProps>(gate!.props);
      expect(props.project).toBe(input.activeProject);
      expect(props.capabilities.project.projectReadable).toBe(false);
      props.onOpenSettings();
      expect(input.onNavigate).toHaveBeenCalledWith('settings', 'advanced');
    });

    it(`${route} changes the recovery section only after navigation is accepted`, async () => {
      for (const accepted of [false, true]) {
        const input = createAppShellPagesFixture({
          route,
          activeProject: createShellProjectFixture({
            databaseMode: 'read-only',
            compatibility: 'integrity-failed',
            readOnlyReason: 'integrity-failed',
          }),
          onTransitionToRoute: vi.fn(async () => accepted),
        });
        const gate = elements(renderAppShellPagesFixture(input)).find(
          (element) => element.type === ReferenceProjectReadGate,
        );
        const props = contractInput<ReferenceProjectReadGateProps>(gate!.props);
        props.onOpenRecovery();
        expect(input.onDataToolsSectionChange).not.toHaveBeenCalled();
        await flush();
        expect(input.onTransitionToRoute).toHaveBeenCalledWith('recovery');
        if (accepted) expect(input.onDataToolsSectionChange).toHaveBeenCalledWith('recovery');
        else expect(input.onDataToolsSectionChange).not.toHaveBeenCalled();
      }
    });
  }

  it('keeps workflow empty chooser and readable project progress', () => {
    for (const project of [null, createShellProjectFixture({ databaseMode: 'read-only' })]) {
      const input = createAppShellPagesFixture({ route: 'workflow', activeProject: project });
      const gate = elements(renderAppShellPagesFixture(input)).find(
        (element) => element.type === ReferenceProjectReadGate,
      );
      expect(gate).toBeDefined();
      const props = contractInput<ReferenceProjectReadGateProps>(gate!.props);
      const page = elements(ReferenceProjectReadGate(props)).find(
        (element) => element.type === ReferenceWorkflowPage,
      );
      expect(page).toBeDefined();
      expect(Boolean(page!.props.progress)).toBe(Boolean(project));
      expect(page!.props.projectId).toBe(project?.projectId ?? null);
    }
  });

  it('persists beginner mode only after an accepted transition from structure', async () => {
    for (const accepted of [false, true]) {
      const input = createAppShellPagesFixture({
        route: 'structure',
        activeProject: createShellProjectFixture(),
        onTransitionToRoute: vi.fn(async () => accepted),
      });
      const page = elements(renderAppShellPagesFixture(input)).find(
        (node) => node.type === PlanningWorkbench,
      );
      const props = contractInput<ComponentProps<typeof PlanningWorkbench>>(page!.props);
      expect(props.disclosureMode).toBe('professional');
      props.onDisclosureModeChange('beginner');
      expect(input.onSaveSettings).not.toHaveBeenCalled();
      await flush();
      expect(input.onTransitionToRoute).toHaveBeenCalledWith('planning');
      if (accepted) expect(input.onSaveSettings).toHaveBeenCalledWith({ defaultMode: 'beginner' });
      else expect(input.onSaveSettings).not.toHaveBeenCalled();
    }
  });
  it('opens the real state-review section without changing sections after cancelled navigation', async () => {
    for (const accepted of [false, true]) {
      const input = createAppShellPagesFixture({
        route: 'skills',
        activeProject: createShellProjectFixture(),
        onTransitionToRoute: vi.fn(async () => accepted),
      });
      const skill = elements(renderAppShellPagesFixture(input)).find(
        (element) => element.type === ReferenceSkillsPage,
      );
      const props = contractInput<ReferenceSkillsPageProps>(skill!.props);
      props.onOpenStateReview();
      expect(input.onCanonSectionChange).not.toHaveBeenCalled();
      await flush();
      expect(input.onTransitionToRoute).toHaveBeenCalledWith('canon');
      if (accepted) expect(input.onCanonSectionChange).toHaveBeenCalledWith('proposals');
      else expect(input.onCanonSectionChange).not.toHaveBeenCalled();
    }
  });
});
