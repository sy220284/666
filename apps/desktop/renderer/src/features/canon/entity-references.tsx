import { useCallback, useState } from 'react';
import type { Entity } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import {
  searchResultNavigationTarget,
  type AuthorNavigationTarget,
} from '../../shell/navigation-target.js';

interface Props {
  bridge: RendererBridgeAdapter;
  projectId: string;
  entity: Entity;
  onNavigate: (target: AuthorNavigationTarget) => void;
}

export function EntityReferences(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details data-entity-references onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>查看关联资料与正文提及</summary>
      {open && <ReferenceList {...props} />}
    </details>
  );
}

function ReferenceList({ bridge, projectId, entity, onNavigate }: Props) {
  const [term, setTerm] = useState(entity.name);
  const loadNotes = useCallback(
    () =>
      bridge.research.list(
        { projectId, targetType: 'entity', targetId: entity.id, includeArchived: false },
        { mode: 'share' },
      ),
    [bridge, projectId, entity.id],
  );
  const loadText = useCallback(
    () =>
      bridge.searchTools.search(
        {
          projectId,
          query: term,
          sourceTypes: ['draft', 'version'],
          includeArchived: false,
          limit: 50,
        },
        { mode: 'share' },
      ),
    [bridge, projectId, term],
  );
  const linked = useBridgeQuery('linked:' + projectId + ':' + entity.id, loadNotes);
  const text = useBridgeQuery('mentions:' + projectId + ':' + term, loadText);
  return (
    <div>
      <h3>明确关联的资料</h3>
      {linked.data ? (
        <>
          {linked.data.notes.map((note) => (
            <p key={note.id}>
              <button
                type="button"
                onClick={() =>
                  onNavigate({ type: 'research-note', projectId, noteId: note.id, query: null })
                }
              >
                {note.title}
              </button>
            </p>
          ))}
          {linked.data.attachments.map((file) => (
            <p key={file.id}>附件 · {file.displayName}</p>
          ))}
          {!linked.data.notes.length && !linked.data.attachments.length && <p>暂无关联资料。</p>}
        </>
      ) : (
        <p>{linked.error ? authorErrorSummary(linked.error) : '正在读取关联资料…'}</p>
      )}
      <h3>可能的正文提及</h3>
      <label>
        按名称或别名查找
        <select value={term} onChange={(event) => setTerm(event.currentTarget.value)}>
          {Array.from(new Set([entity.name, ...entity.aliases])).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <p>最多显示 50 条。同名匹配需要核对，不会自动写入设定。</p>
      {text.data ? (
        <>
          {text.data.indexStatus !== 'ready' && <p>索引正在更新，结果可能不完整。</p>}
          {!text.data.items.length && <p>当前稿和历史版本均未找到匹配。</p>}
          {text.data.items.map((item, index) => {
            const target = searchResultNavigationTarget(projectId, item, term);
            return (
              <article key={item.targetId + ':' + item.anchorId + ':' + index}>
                <button
                  type="button"
                  disabled={!target}
                  onClick={() => {
                    if (target) onNavigate(target);
                  }}
                >
                  {item.sourceType === 'draft' ? '当前稿' : '历史版本'} · {item.title}
                </button>
                <p>{item.excerpt}</p>
              </article>
            );
          })}
        </>
      ) : (
        <p>{text.error ? authorErrorSummary(text.error) : '正在查找正文…'}</p>
      )}
    </div>
  );
}
