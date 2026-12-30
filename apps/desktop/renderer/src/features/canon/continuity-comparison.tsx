import { useCallback, useState } from 'react';
import type { ContinuityCatalog } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { authorJsonValue } from '../../presentation/author-value-format.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';
import {
  authorStateLabel,
  chapterName,
  entityName,
  knowledgeStatusLabel,
  ChapterNameSelect,
  EntityNameSelect,
  type CanonAuthorReferences,
} from './canon-author-fields.js';

type State = ContinuityCatalog['entityStates'][number];
export function stateText(row: State, refs: CanonAuthorReferences) {
  if (
    (row.semanticKind === 'holder' || row.semanticKind === 'location') &&
    typeof row.value === 'string'
  )
    return entityName(refs, row.value);
  if (row.semanticKind === 'life_status') return row.value === 'alive' ? '生存' : '死亡';
  return authorJsonValue(row.value);
}
interface Entry {
  title: string;
  value: string;
  id: string;
  from: string;
  source: string | null;
}
export function chapterEntries(
  catalog: ContinuityCatalog,
  refs: CanonAuthorReferences,
  entityId: string,
) {
  const result = new Map<string, Entry>();
  for (const row of catalog.entityStates) {
    if (entityId && row.entityId !== entityId) continue;
    const field = row.semanticKind === 'holder' ? '持有人' : authorStateLabel(row.stateKey);
    result.set(JSON.stringify(['state', row.entityId, row.stateKey]), {
      title: entityName(refs, row.entityId) + ' · ' + field,
      value: stateText(row, refs),
      id: row.id,
      from: row.validFromChapterId,
      source: row.sourceVersionId,
    });
  }
  for (const row of catalog.knowledgeStates) {
    if (entityId && row.characterId !== entityId) continue;
    result.set(JSON.stringify(['knowledge', row.characterId, row.informationKey]), {
      title: entityName(refs, row.characterId) + ' · ' + row.informationKey,
      value: [knowledgeStatusLabel(row.knowledgeStatus), row.notes].filter(Boolean).join(' · '),
      id: row.id,
      from: row.validFromChapterId,
      source: row.sourceVersionId,
    });
  }
  for (const row of catalog.relationships) {
    if (entityId && row.fromCharacterId !== entityId && row.toCharacterId !== entityId) continue;
    result.set(
      JSON.stringify(['relation', row.fromCharacterId, row.toCharacterId, row.category, row.label]),
      {
        title: entityName(refs, row.fromCharacterId) + ' → ' + entityName(refs, row.toCharacterId),
        value: row.label,
        id: row.id,
        from: row.validFromChapterId,
        source: row.sourceVersionId,
      },
    );
  }
  return result;
}
interface Props {
  bridge: RendererBridgeAdapter;
  projectId: string;
  references: CanonAuthorReferences;
  onNavigate: (target: AuthorNavigationTarget) => void;
}
function useChapter(props: Props, id: string) {
  const { projectId, bridge } = props;
  const load = useCallback(
    () =>
      bridge.continuity.list(
        {
          projectId,
          effectiveAtChapterId: id,
          query: '',
          includeHistory: false,
          includeArchivedEvents: false,
        },
        { mode: 'share' },
      ),
    [bridge, id, projectId],
  );
  return useBridgeQuery('compare:' + projectId + ':' + id, load);
}
export function ContinuityComparison(props: Props) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [entity, setEntity] = useState('');
  return (
    <details className="feature-card">
      <summary>对比两章的人物、知情与物品状态</summary>
      <div className="filter-bar">
        <label>
          基准章节
          <ChapterNameSelect
            references={props.references}
            value={first}
            onChange={(e) => setFirst(e.currentTarget.value)}
          />
        </label>
        <label>
          对照章节
          <ChapterNameSelect
            references={props.references}
            value={second}
            onChange={(e) => setSecond(e.currentTarget.value)}
          />
        </label>
        <label>
          人物或设定
          <EntityNameSelect
            references={props.references}
            emptyLabel="全部条目"
            value={entity}
            onChange={(e) => setEntity(e.currentTarget.value)}
          />
        </label>
      </div>
      {first &&
        second &&
        (first === second ? (
          <p>请选择两个不同的章节。</p>
        ) : (
          <Changes {...props} first={first} second={second} entity={entity} />
        ))}
    </details>
  );
}
function Changes(props: Props & { first: string; second: string; entity: string }) {
  const { references, entity, projectId, onNavigate } = props;
  const a = useChapter(props, props.first);
  const b = useChapter(props, props.second);
  const error = a.error ?? b.error;
  if (error) return <p role="alert">{authorErrorSummary(error)}</p>;
  if (!a.data || !b.data) return <p>正在读取两章生效的记录…</p>;
  const from = chapterEntries(a.data, references, entity);
  const to = chapterEntries(b.data, references, entity);
  const keys = Array.from(new Set([...from.keys(), ...to.keys()])).filter(
    (k) => from.get(k)?.id !== to.get(k)?.id,
  );
  const versions = new Map(references.versions.map((v) => [v.id, v.chapterId]));
  function side(entry: Entry | undefined) {
    if (!entry) return '无生效记录';
    const versionId = entry.source;
    const chapterId = versionId && versions.get(versionId);
    return (
      <>
        {entry.value} · 自{chapterName(references, entry.from)}起{' '}
        {versionId &&
          (chapterId ? (
            <button
              type="button"
              onClick={() =>
                onNavigate({ type: 'version', projectId, chapterId, versionId, query: null })
              }
            >
              查看依据定稿
            </button>
          ) : (
            <span>来源版本待核对</span>
          ))}
      </>
    );
  }
  return (
    <div>
      <p>生效记录变化 {keys.length} 项，含同值换源。未记录不代表人物不知情。</p>
      {keys.map((key) => (
        <article key={key}>
          <strong>{(from.get(key) ?? to.get(key))?.title}</strong>
          <p>基准章 · {side(from.get(key))}</p>
          <p>对照章 · {side(to.get(key))}</p>
        </article>
      ))}
    </div>
  );
}
