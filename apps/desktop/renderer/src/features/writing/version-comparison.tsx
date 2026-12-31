import { useCallback, useState } from 'react';
import type { DraftDocument, VersionDocument, VersionSummary } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { ReviewDiffPanel } from './review-diff-panel.js';

interface Props {
  disabled: boolean;
  onRestore: (logicalBlockId: string, expectedHash: string) => void;
  bridge: RendererBridgeAdapter;
  draft: DraftDocument;
  selected: VersionDocument;
  versions: readonly VersionSummary[];
}
interface TextSide {
  title: string;
  text: string;
}
function ReadVersion({
  bridge,
  version,
  render,
}: {
  bridge: RendererBridgeAdapter;
  version: VersionSummary;
  render: (side: TextSide) => React.ReactNode;
}) {
  const { projectId, chapterId, versionId } = version;
  const load = useCallback(
    () => bridge.version.get({ projectId, chapterId, versionId }, { mode: 'share' }),
    [bridge, projectId, chapterId, versionId],
  );
  const result = useBridgeQuery(
    'comparison:' + projectId + ':' + chapterId + ':' + versionId,
    load,
  );
  if (!result.data)
    return (
      <p>
        {result.error ? authorErrorSummary(result.error) : '正在读取历史版本…'}
        <button
          type="button"
          disabled={result.state === 'loading'}
          onClick={() => void result.refresh()}
        >
          重试
        </button>
      </p>
    );
  return (
    <>
      {render({ title: version.title, text: result.data.blocks.map((b) => b.text).join('\n\n') })}
    </>
  );
}
export function VersionComparison({
  bridge,
  draft,
  selected,
  versions,
  disabled,
  onRestore,
}: Props) {
  const [leftId, setLeft] = useState('');
  const [baseId, setBase] = useState('');
  const options = versions.filter(
    (v) =>
      v.projectId === selected.projectId &&
      v.chapterId === selected.chapterId &&
      v.versionId !== selected.versionId,
  );
  const left = options.find((v) => v.versionId === leftId);
  const base = options.find((v) => v.versionId === baseId && baseId !== leftId);
  const rightText = selected.blocks.map((b) => b.text).join('\n\n');
  function review(side: TextSide, origin?: TextSide) {
    return (
      <ReviewDiffPanel
        comparisonText={rightText}
        comparisonTitle={selected.title}
        currentTitle={side.title}
        currentText={side.text}
        baseTitle={origin?.title}
        baseText={origin?.text}
        marker="version"
      />
    );
  }
  function withBase(side: TextSide) {
    return base ? (
      <ReadVersion bridge={bridge} version={base} render={(origin) => review(side, origin)} />
    ) : (
      review(side)
    );
  }
  return (
    <section>
      {options.length > 0 && (
        <div className="filter-bar">
          <label>
            左侧对照
            <select
              value={leftId}
              onChange={(e) => {
                setLeft(e.currentTarget.value);
                if (e.currentTarget.value === baseId) setBase('');
              }}
            >
              <option value="">当前已保存稿</option>
              {options.map((v) => (
                <option key={v.versionId} value={v.versionId}>
                  {v.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            第三栏参考版本
            <select value={baseId} onChange={(e) => setBase(e.currentTarget.value)}>
              <option value="">仅对比两版</option>
              {options
                .filter((v) => v.versionId !== leftId)
                .map((v) => (
                  <option key={v.versionId} value={v.versionId}>
                    {v.title}
                  </option>
                ))}
            </select>
          </label>
          <p>右侧为「{selected.title}」。修改统计只比较左右两版，第三栏仅供同步阅读。</p>
        </div>
      )}
      {!left && (
        <ParagraphRestore
          key={draft.draftId + ':' + draft.revision}
          draft={draft}
          selected={selected}
          disabled={disabled}
          onRestore={onRestore}
        />
      )}
      {left ? (
        <ReadVersion bridge={bridge} version={left} render={withBase} />
      ) : (
        withBase({ title: '当前已保存稿', text: draft.blocks.map((b) => b.text).join('\n\n') })
      )}
    </section>
  );
}

function ParagraphRestore({
  draft,
  selected,
  disabled,
  onRestore,
}: Pick<Props, 'draft' | 'selected' | 'disabled' | 'onRestore'>) {
  const [id, setId] = useState('');
  const historical = new Map(selected.blocks.map((block) => [block.logicalBlockId, block]));
  const choices = draft.blocks.flatMap((target, index) => {
    const source = historical.get(target.logicalBlockId);
    if (
      !source ||
      !target.contentHash ||
      target.locked ||
      target.blockType !== 'paragraph' ||
      source.blockType !== 'paragraph' ||
      source.text === target.text
    )
      return [];
    return [{ target, source, index, hash: target.contentHash }];
  });
  const choice = choices.find((item) => item.target.logicalBlockId === id);
  return (
    <details className="paragraph-restore">
      <summary>只恢复一段（{choices.length} 段可选）</summary>
      <p>
        仅列出标识一致、文字有变化且当前未锁定的段落。恢复会自动留档，保留当前段落顺序，带回历史段落的格式、来源和锁定状态。
      </p>
      {choices.length > 0 && (
        <label>
          按当前稿段序选择
          <select value={id} onChange={(event) => setId(event.currentTarget.value)}>
            <option value="">选择要恢复的段落</option>
            {choices.map(({ target, index }) => (
              <option key={target.logicalBlockId} value={target.logicalBlockId}>
                第 {index + 1} 段 · {target.text.slice(0, 36)}
              </option>
            ))}
          </select>
        </label>
      )}
      {choice && (
        <>
          <div className="restore-preview">
            <div>
              <h4>当前段落</h4>
              <p>{choice.target.text}</p>
            </div>
            <div>
              <h4>恢复后{choice.source.locked ? '（锁定）' : ''}</h4>
              <p>{choice.source.text}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onRestore(choice.target.logicalBlockId, choice.hash)}
          >
            留档并恢复第 {choice.index + 1} 段
          </button>
        </>
      )}
    </details>
  );
}
