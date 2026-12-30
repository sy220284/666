import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import type { createElement as createReactElement, ReactElement } from 'react';
import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { useChapterSession } from '../../apps/desktop/renderer/src/features/writing/use-chapter-session.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const requireRenderer = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = requireRenderer('react') as { createElement: typeof createReactElement };
const { act, create } = requireRenderer('react-test-renderer') as {
  act: (fn: () => void | Promise<void>) => Promise<void>;
  create: (element: ReactElement) => { unmount(): void };
};

describe('chapter session exact navigation', () => {
  it.each([
    ['deleted-chapter', false],
    [null, true],
  ] as const)(
    'opens the first available chapter only without a target (%s)',
    async (navigationChapterId, shouldOpen) => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      const first = { id: 'available-chapter', title: '可用章节' };
      const open = vi
        .fn()
        .mockResolvedValue({ state: 'success', data: { draftId: 'current-draft' } });
      const setStatus = vi.fn();
      const input = contractInput<Parameters<typeof useChapterSession>[0]>({
        bridge: contractInput<RendererBridgeAdapter>({
          planning: {
            listStructure: vi
              .fn()
              .mockResolvedValue({ state: 'success', data: { volumes: [{ chapters: [first] }] } }),
          },
          draft: { open },
        }),
        projectId: 'project',
        readOnly: false,
        panel: 'candidates',
        initialContinuation: null,
        navigationChapterId,
        navigationLogicalBlockId: null,
        navigationVersionId: null,
        editor: { current: null },
        activeChapter: { current: null },
        activeDraft: { current: null },
        editorGeneration: { current: 0 },
        flush: vi.fn().mockResolvedValue(true),
        mountEditor: vi.fn(),
        onStatus: vi.fn(),
        setStatus,
      });
      function Harness() {
        useChapterSession(input);
        return null;
      }
      let view!: ReturnType<typeof create>;
      try {
        await act(async () => {
          view = create(createElement(Harness));
          await Promise.resolve();
          await Promise.resolve();
        });
        if (shouldOpen)
          expect(open).toHaveBeenCalledWith(
            { projectId: 'project', chapterId: 'available-chapter' },
            { mode: 'replace' },
          );
        else {
          expect(open).not.toHaveBeenCalled();
          expect(setStatus).toHaveBeenCalledWith(expect.stringContaining('目标章节'), true);
        }
      } finally {
        if (view) await act(async () => view.unmount());
        vi.unstubAllGlobals();
      }
    },
  );
});
