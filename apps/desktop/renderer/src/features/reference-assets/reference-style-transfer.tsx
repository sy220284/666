import { useCallback, useState } from 'react';

import type { Chapter, DraftDocument, ProjectWorkspaceSummary } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import {
  confirmRegisteredUnsavedChanges,
  useUnsavedChangesGuard,
} from '../../runtime/unsaved-changes.js';
import { CandidateReviewPanel } from '../writing/candidate-review-panel.js';
import { buildStyleTransferInstruction } from './reference-assets-model.js';
import { ReferenceResourceFeedback } from './reference-assets-shared.js';

interface StyleTransferPanelProps {
  readonly bridge: RendererBridgeAdapter;
  readonly project: ProjectWorkspaceSummary;
  readonly selectedChapterId?: string | null;
  readonly onManageStyle: () => void;
}

/** 只准备既有改写任务；生成、预览、采用和撤销继续由建议稿工作台负责。 */
export function ReferenceStyleTransferPanel({
  bridge,
  project,
  selectedChapterId,
  onManageStyle,
}: StyleTransferPanelProps) {
  const loadSettings = useCallback(
    () => bridge.longformAi.getSettings(project.projectId, { mode: 'share' }),
    [bridge, project.projectId],
  );
  const loadStructure = useCallback(
    () => bridge.planning.listStructure(project.projectId, { mode: 'share' }),
    [bridge, project.projectId],
  );
  const settings = useBridgeQuery(`reference-style-transfer:${project.projectId}`, loadSettings);
  const structure = useBridgeQuery(
    `reference-style-transfer-chapters:${project.projectId}`,
    loadStructure,
  );
  const [chapterId, setChapterId] = useState(selectedChapterId ?? '');
  const [supplement, setSupplement] = useState('');
  const [error, setError] = useState('');
  const [session, setSession] = useState<{
    readonly chapter: Chapter;
    readonly instruction: string;
  } | null>(null);
  const unsaved = useUnsavedChangesGuard('风格迁移要求');
  const profile =
    settings.data?.styleProfiles.find((item) => item.id === settings.data?.activeStyleProfileId) ??
    null;
  const chapters = structure.data?.volumes.flatMap((volume) => volume.chapters) ?? [];
  const chapter = chapters.find((item) => item.id === chapterId) ?? chapters[0] ?? null;
  const readOnly = project.databaseMode !== 'read-write';

  if (session) {
    return (
      <ReferenceStyleTransferReview
        key={`${project.projectId}:${session.chapter.id}`}
        bridge={bridge}
        project={project}
        chapter={session.chapter}
        instruction={session.instruction}
        onClose={() =>
          void (async () => {
            if (await confirmRegisteredUnsavedChanges('返回风格迁移设置')) setSession(null);
          })()
        }
      />
    );
  }

  return (
    <section className="feature-card reference-style-transfer">
      <div className="feature-card__heading">
        <div>
          <h2>保留故事，换一种表达</h2>
          <p>选择已保存的正文。改写先成为建议稿，由你决定是否采用。</p>
        </div>
        <button type="button" className="quiet-button" onClick={onManageStyle}>
          管理文风
        </button>
      </div>
      <ReferenceResourceFeedback resource={settings} label="文风" />
      <ReferenceResourceFeedback resource={structure} label="章节" />
      {settings.state === 'success' ? (
        <p className="reference-style-current">
          当前文风 · <strong>{profile?.name ?? '尚未选择'}</strong>
        </p>
      ) : null}
      {profile?.instructions.length ? (
        <ul className="reference-style-instructions">
          {profile.instructions.map((instruction, index) => (
            <li key={`${index}:${instruction}`}>{instruction}</li>
          ))}
        </ul>
      ) : settings.state === 'success' ? (
        <p>先到文风管理保存当前文风。</p>
      ) : null}
      <label>
        改写章节
        <select
          value={chapter?.id ?? ''}
          disabled={!chapters.length || readOnly}
          onChange={(event) => setChapterId(event.target.value)}
        >
          {!chapters.length ? <option value="">还没有章节</option> : null}
          {structure.data?.volumes.map((volume) => (
            <optgroup key={volume.id} label={volume.title}>
              {volume.chapters.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label>
        补充要求（可选）
        <textarea
          value={supplement}
          maxLength={4000}
          disabled={readOnly}
          placeholder="例如：保留对白中的口头禅"
          onChange={(event) => {
            setSupplement(event.target.value);
            unsaved.markDirty();
          }}
        />
      </label>
      <p className="reference-style-preserve">保留事实、人物、剧情与伏笔，只调整语言表达。</p>
      {error ? (
        <p role="alert" className="safety-inline is-error">
          {error}
        </p>
      ) : null}
      <button
        className="primary-button"
        type="button"
        disabled={readOnly || !chapter || !profile?.instructions.some((line) => line.trim())}
        onClick={() => {
          if (!chapter || readOnly) return;
          try {
            const instruction = buildStyleTransferInstruction(profile, supplement);
            unsaved.clearDirty();
            setError('');
            setSession({ chapter, instruction });
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : '请检查文风要求。');
          }
        }}
      >
        准备改写
      </button>
    </section>
  );
}

function ReferenceStyleTransferReview({
  bridge,
  project,
  chapter,
  instruction,
  onClose,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly project: ProjectWorkspaceSummary;
  readonly chapter: Chapter;
  readonly instruction: string;
  readonly onClose: () => void;
}) {
  const load = useCallback(
    () =>
      bridge.draft.open({ projectId: project.projectId, chapterId: chapter.id }, { mode: 'share' }),
    [bridge, project.projectId, chapter.id],
  );
  const source = useBridgeQuery(`reference-style-draft:${project.projectId}:${chapter.id}`, load);
  const [replacement, setReplacement] = useState<DraftDocument | null>(null);
  const [message, setMessage] = useState('');
  const draft = replacement ?? source.data;
  return (
    <div className="reference-style-review">
      <div className="feature-card__heading">
        <h2>{chapter.title}</h2>
        <button type="button" onClick={onClose}>
          返回设置
        </button>
      </div>
      <ReferenceResourceFeedback resource={source} label="正文" />
      {message ? <p role="status">{message}</p> : null}
      {draft ? (
        <CandidateReviewPanel
          bridge={bridge}
          project={project}
          chapter={chapter}
          draft={draft}
          disclosureMode="beginner"
          initialGenerationMode="rewrite"
          initialGenerationInstruction={instruction}
          flush={() => Promise.resolve(true)}
          getRewriteSelectionAnchor={() => Promise.resolve(null)}
          onDraftReplace={(next, notice) => {
            setReplacement(next);
            setMessage(notice);
          }}
          onClose={onClose}
        />
      ) : null}
    </div>
  );
}
