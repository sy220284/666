import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import {
  ReferenceProjectsPage,
  type ReferenceProjectsPageProps,
} from '../../apps/desktop/renderer/src/features/reference-projects/reference-projects-page.js';
import {
  createAppShellPagesFixture,
  createShellProjectFixture,
  renderAppShellPagesFixture,
} from '../testkit/app-shell-pages-fixture.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

function elements(node: unknown): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...elements(element.props.children)];
}

describe('项目内明确的正文与审阅入口', () => {
  for (const lastPanel of ['versions', 'candidates'] as const) {
    it(`上次停留${lastPanel}时继续写作仍进入正文，审阅入口分别进入正确页面`, () => {
      const project = createShellProjectFixture();
      const input = createAppShellPagesFixture({
        route: 'projects',
        activeProject: project,
        continuation: {
          projectId: project.projectId,
          chapterId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          chapterTitle: '第一章',
          draftId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          draftRevision: 0,
          logicalBlockId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          expectedBlockHash: 'a'.repeat(64),
          cursorOffset: 0,
          scrollTop: 0,
          panel: lastPanel,
          status: 'ready',
          updatedAt: '2026-12-31T09:00:00.000Z',
        },
      });
      const page = elements(renderAppShellPagesFixture(input)).find(
        (element) => element.type === ReferenceProjectsPage,
      );
      expect(page).toBeDefined();
      const props = contractInput<ReferenceProjectsPageProps>(page!.props);
      props.onContinue();
      expect(input.onTransitionToRoute).toHaveBeenLastCalledWith('writing');
      props.onOpenVersions();
      expect(input.onTransitionToRoute).toHaveBeenLastCalledWith('versions');
      props.onOpenCandidates();
      expect(input.onTransitionToRoute).toHaveBeenLastCalledWith('candidates');
      expect(input.onNavigateToAuthorTarget).not.toHaveBeenCalled();
      expect(input.onSaveSettings).not.toHaveBeenCalled();
    });
  }
});
