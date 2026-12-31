import type { Dispatch, SetStateAction } from 'react';

import type { Chapter, ProjectWorkspaceSummary } from '@worldforge/contracts';

import type { WritingPanel } from './writing-workbench-types.js';

interface WritingWorkbenchHeaderProps {
  readonly project: ProjectWorkspaceSummary;
  readonly chapter: Chapter | null;
  readonly panel: WritingPanel;
  readonly outlineVisible: boolean;
  readonly contextVisible: boolean;
  readonly focusMode: boolean;
  readonly editorState: string;
  readonly editorFailure: boolean;
  readonly setOutlineVisible: Dispatch<SetStateAction<boolean>>;
  readonly setContextVisible: Dispatch<SetStateAction<boolean>>;
  readonly onPanelChange: (panel: WritingPanel) => void;
  readonly rememberCurrentSelection: () => void;
  readonly backToProject: () => Promise<void>;
  readonly toggleFocusMode: () => void;
}

export function WritingWorkbenchHeader({
  project,
  chapter,
  panel,
  outlineVisible,
  contextVisible,
  focusMode,
  editorState,
  editorFailure,
  setOutlineVisible,
  setContextVisible,
  onPanelChange,
  rememberCurrentSelection,
  backToProject,
  toggleFocusMode,
}: WritingWorkbenchHeaderProps) {
  return (
    <header className="feature-heading writing-heading" data-writing-panel={panel}>
      <div className="writing-heading__topline">
        <div className="writing-heading__identity">
          <button
            className="quiet-button"
            data-back-project
            type="button"
            onPointerDownCapture={rememberCurrentSelection}
            onClick={() => void backToProject()}
          >
            返回
          </button>
          <div>
            <p className="writing-heading__eyebrow">{project.name}</p>
            <h1>{chapter?.title ?? '选择章节开始写作'}</h1>
          </div>
        </div>
        <div className="feature-heading__actions writing-heading__actions">
          <button
            aria-pressed={outlineVisible}
            data-toggle-writing-outline
            type="button"
            onClick={() => setOutlineVisible((visible) => !visible)}
          >
            {outlineVisible ? '隐藏目录' : '显示目录'}
          </button>
          <button
            aria-pressed={contextVisible}
            data-toggle-writing-context
            type="button"
            onClick={() => setContextVisible((visible) => !visible)}
          >
            {contextVisible ? '隐藏写作辅助' : '显示写作辅助'}
          </button>
          <button
            aria-pressed={focusMode}
            data-toggle-focus-mode
            type="button"
            onPointerDownCapture={rememberCurrentSelection}
            onClick={toggleFocusMode}
          >
            {focusMode ? '退出沉浸' : '沉浸写作'}
          </button>
        </div>
      </div>
      <div className="writing-heading__workspace-bar">
        <nav className="writing-panel-nav" aria-label="章节工作区">
          <button
            aria-current={panel === 'editor' ? 'page' : undefined}
            type="button"
            onClick={() => onPanelChange('editor')}
          >
            {panel === 'editor' ? '正文' : '返回正文'}
          </button>
          <button
            data-open-candidate-preview
            type="button"
            aria-current={panel === 'candidates' ? 'page' : undefined}
            disabled={!chapter}
            onPointerDownCapture={rememberCurrentSelection}
            onClick={() => onPanelChange('candidates')}
          >
            智能助手
          </button>
          <button
            data-open-versions
            data-create-version
            type="button"
            aria-current={panel === 'versions' ? 'page' : undefined}
            disabled={!chapter}
            onPointerDownCapture={rememberCurrentSelection}
            onClick={() => onPanelChange('versions')}
          >
            历史版本
          </button>
        </nav>
        {editorFailure || panel !== 'editor' ? (
          <p
            className={editorFailure ? 'writing-save-state is-error' : 'writing-save-state'}
            data-writing-header-state
          >
            {editorState}
          </p>
        ) : null}
      </div>
    </header>
  );
}
