import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import type { ResearchCatalog, ResearchReference } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import {
  MAX_REFERENCES,
  researchReferenceKey,
  researchSelectionSnapshot,
  setResearchReferenceSelected,
  subscribeResearchSelection,
} from '../../bridge/research-reference-selection.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';

interface Scope {
  bridge: RendererBridgeAdapter;
  projectId: string;
  chapterId: string;
}
interface Source {
  ref: ResearchReference;
  title: string;
  body: string;
  archived: boolean;
}
export function researchChoices(
  catalog: ResearchCatalog,
  chapterId: string,
  selected: readonly ResearchReference[],
  query: string,
) {
  const archivedNotes = new Set(
    catalog.notes.filter((note) => note.status === 'archived').map((note) => note.id),
  );
  const sources: Source[] = [
    ...catalog.notes.map((n) => ({
      ref: { sourceType: 'note' as const, sourceId: n.id },
      title: n.title,
      body: n.body,
      archived: n.status === 'archived',
    })),
    ...catalog.attachments.map((a) => ({
      ref: { sourceType: 'attachment' as const, sourceId: a.id },
      title: a.displayName,
      body: '仅引用附件信息，不发送文件正文。',
      archived: a.noteId !== null && archivedNotes.has(a.noteId),
    })),
  ];
  const byKey = new Map(sources.map((s) => [researchReferenceKey(s.ref), s]));
  const chosen = new Set(selected.map(researchReferenceKey));
  const linked = new Set(
    catalog.links
      .filter((l) => l.targetType === 'chapter' && l.targetId === chapterId)
      .map(researchReferenceKey),
  );
  const term = query.trim().toLowerCase();
  const options = sources.filter((s) => {
    const key = researchReferenceKey(s.ref);
    if (s.archived || chosen.has(key)) return false;
    return term
      ? s.title.toLowerCase().includes(term) ||
          (s.ref.sourceType === 'note' && s.body.toLowerCase().includes(term))
      : linked.has(key);
  });
  return {
    chosen: selected.map(
      (ref) =>
        byKey.get(researchReferenceKey(ref)) ?? {
          ref,
          title: '原资料不可用，请移除',
          body: '',
          archived: true,
        },
    ),
    options: options.slice(0, 20),
    total: options.length,
  };
}

export function ChapterResearch(props: Scope) {
  const [open, setOpen] = useState(false);
  const selected = useSyncExternalStore(
    subscribeResearchSelection,
    () => researchSelectionSnapshot(props.projectId),
    () => researchSelectionSnapshot(props.projectId),
  );
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        下次生成的素材 · 已选 {selected.length}/{MAX_REFERENCES}
      </summary>
      {open && <Choices {...props} selected={selected} />}
    </details>
  );
}
function Choices({
  bridge,
  projectId,
  chapterId,
  selected,
}: Scope & { selected: readonly ResearchReference[] }) {
  const [query, setQuery] = useState('');
  const [term, setTerm] = useState('');
  const load = useCallback(
    () => bridge.research.list({ projectId, includeArchived: true }, { mode: 'share' }),
    [bridge, projectId],
  );
  const result = useBridgeQuery('chapter-materials:' + projectId, load);
  const choices = useMemo(
    () => (result.data ? researchChoices(result.data, chapterId, selected, term) : null),
    [result.data, chapterId, selected, term],
  );
  if (!choices)
    return (
      <p>
        {result.error ? authorErrorSummary(result.error) : '正在读取本作品资料…'}
        <button
          type="button"
          disabled={result.state === 'loading'}
          onClick={() => void result.refresh()}
        >
          重新读取
        </button>
      </p>
    );
  const { chosen, options, total } = choices;
  function row(source: Source, checked: boolean) {
    const match = term ? source.body.toLowerCase().indexOf(term.toLowerCase()) : 0;
    const start = Math.max(0, match - 60);
    return (
      <article key={researchReferenceKey(source.ref)}>
        <label>
          <input
            type="checkbox"
            checked={checked}
            disabled={!checked && chosen.length >= MAX_REFERENCES}
            onChange={(event) =>
              setResearchReferenceSelected(projectId, source.ref, event.currentTarget.checked)
            }
          />
          {source.title}
          {source.archived ? ' · 已归档或不可用' : ''}
        </label>
        <p>
          {start > 0 ? '…' : ''}
          {source.body.slice(start, start + 200)}
          {source.body.length > start + 200 ? '…' : ''}
        </p>
        {match >= 16000 && (
          <p role="alert">命中位置超出单条发送上限。请先把需要的段落整理为短笔记。</p>
        )}
      </article>
    );
  }
  return (
    <div>
      <p>
        勾选后用于本作品下一次生成，切换章节会保留。成功启动后自动清空本次已用项。笔记从开头截取，每条最多
        16000 字符，合计最多 64000 字符，含来源信息。下方仅显示摘录。
      </p>
      {chosen.map((s) => row(s, true))}
      <label>
        检索素材
        <input
          type="search"
          value={query}
          maxLength={240}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </label>
      <button type="button" onClick={() => setTerm(query.trim())}>
        搜索全部资料
      </button>
      <button
        type="button"
        onClick={() => {
          setQuery('');
          setTerm('');
        }}
      >
        只看本章关联
      </button>
      <p>
        {term ? '匹配“' + term + '”' : '本章关联'} · 待选 {total} 条
        {total > 20 ? '，显示前 20 条，请缩小范围' : ''}
      </p>
      {options.map((s) => row(s, false))}
    </div>
  );
}
