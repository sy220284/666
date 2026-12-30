import { useCallback, useState } from 'react';
import type { DraftDocument, VersionDocument, VersionSummary } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { ReviewDiffPanel } from './review-diff-panel.js';

interface Props {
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
export function VersionComparison({ bridge, draft, selected, versions }: Props) {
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
      {left ? (
        <ReadVersion bridge={bridge} version={left} render={withBase} />
      ) : (
        withBase({ title: '当前已保存稿', text: draft.blocks.map((b) => b.text).join('\n\n') })
      )}
    </section>
  );
}
