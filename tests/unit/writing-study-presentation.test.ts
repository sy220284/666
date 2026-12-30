import { createRequire } from 'node:module';

import type { Chapter, ProjectWorkspaceSummary } from '@worldforge/contracts';
import type { ComponentProps, createElement as createReactElement } from 'react';
import type { renderToStaticMarkup as renderReactToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { ReviewDiffPanel } from '../../apps/desktop/renderer/src/features/writing/review-diff-panel.js';
import { WritingWorkbenchHeader } from '../../apps/desktop/renderer/src/features/writing/writing-workbench-header.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as {
  readonly createElement: typeof createReactElement;
};
const { renderToStaticMarkup } = rendererRequire('react-dom/server') as {
  readonly renderToStaticMarkup: typeof renderReactToStaticMarkup;
};

function headerProps(
  overrides: Partial<ComponentProps<typeof WritingWorkbenchHeader>> = {},
): ComponentProps<typeof WritingWorkbenchHeader> {
  return {
    project: contractInput<ProjectWorkspaceSummary>({ name: '山海书' }),
    chapter: contractInput<Chapter>({ title: '渡口来信' }),
    panel: 'editor',
    outlineVisible: true,
    contextVisible: true,
    focusMode: false,
    editorState: '已保存',
    editorFailure: false,
    setOutlineVisible: vi.fn(),
    setContextVisible: vi.fn(),
    onPanelChange: vi.fn(),
    rememberCurrentSelection: vi.fn(),
    backToProject: vi.fn(async () => undefined),
    toggleFocusMode: vi.fn(),
    ...overrides,
  };
}

describe('书房写作界面的可用性契约', () => {
  it('正文、智能助手和历史版本直接可达，保存状态只有原有正文区负责播报', () => {
    const markup = renderToStaticMarkup(
      createElement(WritingWorkbenchHeader, headerProps({ panel: 'candidates' })),
    );
    expect(markup).toContain('aria-label="章节工作区"');
    expect(markup).toContain('data-writing-panel="candidates"');
    expect(markup).toContain('aria-current="page"');
    expect(markup).toContain('data-open-versions');
    expect(markup).toContain('data-create-version');
    expect(markup).toContain('返回正文');
    expect(markup).toContain('渡口来信');
    expect(markup).toContain('山海书');
    expect(markup).not.toContain('<details');
    expect(markup).not.toContain('role="status"');
  });

  it('没有章节时保留目录操作并禁用需要章节的入口', () => {
    const props = headerProps({ chapter: null, editorFailure: true, editorState: '保存失败' });
    const markup = renderToStaticMarkup(createElement(WritingWorkbenchHeader, props));
    expect(markup).toMatch(/data-open-candidate-preview[^>]*disabled=""/u);
    expect(markup).toMatch(/data-open-versions[^>]*disabled=""/u);
    expect(markup).toContain('data-toggle-writing-outline');
    expect(markup).toContain('writing-save-state is-error');
    expect(props.onPanelChange).not.toHaveBeenCalled();
    expect(props.backToProject).not.toHaveBeenCalled();
  });

  it('逐行比较保留两侧稿件名称，窄屏堆叠后仍能识别修改归属', () => {
    const markup = renderToStaticMarkup(
      createElement(ReviewDiffPanel, {
        currentText: '他走向渡口。',
        comparisonText: '他停在渡口。',
        currentTitle: '当前已保存稿',
        comparisonTitle: '新的建议稿',
        marker: 'candidate',
      }),
    );
    expect(markup).toContain('class="review-diff__side-label">当前已保存稿');
    expect(markup).toContain('class="review-diff__side-label">新的建议稿');
    expect(markup).toContain('data-side="current"');
    expect(markup).toContain('data-side="comparison"');
    expect(markup).toContain('<mark>停在</mark>');
    expect(markup).toContain('<del>走向</del>');
  });

  it('三方审阅包含基础版本、当前稿和建议稿的完整可读分区', () => {
    const markup = renderToStaticMarkup(
      createElement(ReviewDiffPanel, {
        baseText: '原来的结尾。',
        baseTitle: '修改前版本',
        currentText: '作者修改后的结尾。',
        comparisonText: '模型建议的结尾。',
        currentTitle: '当前已保存稿',
        comparisonTitle: '新的建议稿',
        marker: 'candidate',
      }),
    );
    expect(markup).toContain('data-review-three-way');
    expect(markup).toContain('data-side="base"');
    expect(markup).toContain('aria-label="修改前版本"');
    expect(markup).toContain('aria-label="当前已保存稿"');
    expect(markup).toContain('aria-label="新的建议稿"');
    expect(markup).toContain('原来的结尾。');
    expect(markup).toContain('作者修改后的结尾。');
    expect(markup).toContain('模型建议的结尾。');
  });
});
