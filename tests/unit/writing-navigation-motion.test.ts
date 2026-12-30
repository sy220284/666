import { createRequire } from 'node:module';

import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useWritingStatus } from '../../apps/desktop/renderer/src/features/writing/use-writing-status.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as {
  readonly createElement: typeof createReactElement;
};
const { act, create } = rendererRequire('react-test-renderer') as {
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
  readonly create: (element: ReactElement) => { unmount(): void };
};

afterEach(() => vi.unstubAllGlobals());

describe('正文定位遵守减弱动效偏好', () => {
  it.each([
    ['full', false, 'smooth'],
    ['reduced', false, 'auto'],
    ['full', true, 'auto'],
    ['reduced', true, 'auto'],
  ] as const)('应用偏好%s、系统减弱%s时使用%s定位', async (preference, systemReduced, behavior) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', { body: { dataset: { motionPreference: preference } } });
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ matches: systemReduced })),
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
    });
    const target = { dataset: { logicalBlockId: 'paragraph-1' }, scrollIntoView: vi.fn() };
    const input = contractInput<Parameters<typeof useWritingStatus>[0]>({
      panel: 'editor',
      editorReady: true,
      editorHost: { current: { querySelectorAll: () => [target] } },
      navigationLogicalBlockId: 'paragraph-1',
      navigationQuery: null,
      statusNotice: null,
      onStatusNoticeConsumed: undefined,
      setFindText: vi.fn(),
    });
    function Harness() {
      useWritingStatus(input);
      return null;
    }
    let renderer!: { unmount(): void };
    await act(async () => {
      renderer = create(createElement(Harness));
    });
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior });
    await act(async () => renderer.unmount());
  });
});
