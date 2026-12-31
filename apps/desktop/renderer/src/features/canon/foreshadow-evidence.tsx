import { useCallback, useState } from 'react';
import type { Foreshadowing, VersionDocument } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeCommand, useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import type { CanonChapterReference } from './canon-author-fields.js';

type Link = Foreshadowing['chapterLinks'][number];
type Props = {
  bridge: RendererBridgeAdapter;
  item: Foreshadowing;
  link: Link;
  chapter: CanonChapterReference;
  readOnly: boolean;
  onRefresh: () => Promise<void>;
};
export function ForeshadowEvidence(props: Props) {
  const [open, setOpen] = useState(false);
  const { link, chapter } = props;
  const anchor = link.evidence;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {chapter.label} ·{' '}
        {anchor ? (anchor.freshness === 'current' ? '已绑定原文' : '原文待复核') : '绑定原文'}
      </summary>
      {open && anchor && <Original {...props} versionId={anchor.versionId} original />}
      {open &&
        (chapter.finalVersionId ? (
          <Original
            key={chapter.finalVersionId}
            {...props}
            versionId={chapter.finalVersionId}
            original={false}
          />
        ) : (
          <p>本章暂无定稿。</p>
        ))}
    </details>
  );
}
function Original({
  bridge,
  item,
  link,
  readOnly,
  onRefresh,
  versionId,
  original,
}: Props & { versionId: string; original: boolean }) {
  const { projectId } = item;
  const { chapterId, evidence } = link;
  const [blockId, setBlockId] = useState('');
  const load = useCallback(
    () => bridge.version.get({ projectId, chapterId, versionId }, { mode: 'share' }),
    [bridge, projectId, chapterId, versionId],
  );
  const result = useBridgeQuery('evidence:' + projectId + ':' + chapterId + ':' + versionId, load);
  const command = useBridgeCommand(onRefresh);
  const blocks = result.data?.blocks;
  if (!blocks) return <p>{result.error ? authorErrorSummary(result.error) : '正在读取原文…'}</p>;
  const block = blocks.find((b) => b.logicalBlockId === (original ? evidence?.blockId : blockId));
  if (original)
    return block && block.contentHash === evidence?.contentHash ? (
      <blockquote>{block.text}</blockquote>
    ) : (
      <p>原证据无法核对，请重新绑定。</p>
    );
  if (readOnly) return null;
  function anchor(b: VersionDocument['blocks'][number]) {
    return { versionId, blockId: b.logicalBlockId, contentHash: b.contentHash };
  }
  return (
    <div className="stacked-form">
      <label>
        选择当前定稿段落
        <select value={blockId} onChange={(event) => setBlockId(event.currentTarget.value)}>
          <option value="">请选择</option>
          {blocks.map((b, i) =>
            b.text.trim() ? (
              <option key={b.logicalBlockId} value={b.logicalBlockId}>
                {i + 1} · {b.text.slice(0, 60)}
              </option>
            ) : null,
          )}
        </select>
      </label>
      {block && <blockquote>{block.text}</blockquote>}
      <button
        type="button"
        disabled={!block || command.pending}
        onClick={() => {
          if (!block) return;
          void command.run(() =>
            bridge.narrativePlanning.saveForeshadowing({
              projectId,
              authority: 'author',
              foreshadowingId: item.id,
              title: item.title,
              description: item.description,
              revealFromChapterId: item.revealFromChapterId,
              revealByChapterId: item.revealByChapterId,
              chapterLinks: item.chapterLinks.map(({ chapterId, role }) => ({ chapterId, role })),
              relations: item.relations,
              evidenceChange: {
                chapterId,
                role: link.role,
                expected: evidence
                  ? {
                      versionId: evidence.versionId,
                      blockId: evidence.blockId,
                      contentHash: evidence.contentHash,
                    }
                  : null,
                next: anchor(block),
              },
            }),
          );
        }}
      >
        {evidence ? '确认重新绑定' : '确认绑定'}
      </button>
      {command.error && <p role="alert">{authorErrorSummary(command.error)} 请重新读取后核对。</p>}
    </div>
  );
}
