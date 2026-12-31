import type { ContinuityCatalog } from '@worldforge/contracts';

import { stateText } from './continuity-comparison.js';
import {
  authorStateLabel,
  chapterName,
  entityName,
  knowledgeStatusLabel,
  recordStatusLabel,
  timelinePrecisionLabel,
  type CanonAuthorReferences,
} from './canon-author-fields.js';
import { LedgerRecord, LedgerSection } from './canon-panel-shared.js';

export function ContinuityResults({
  catalog,
  references,
}: {
  readonly catalog: ContinuityCatalog | null;
  readonly references: CanonAuthorReferences;
}) {
  const holders = catalog ? holderHistory(catalog, references) : [];
  return (
    <div className="ledger-grid" data-continuity-results>
      {holders.length > 0 && (
        <LedgerSection title="唯一物品流转（按当前筛选）">
          {holders.map((row) => (
            <LedgerRecord
              key={row.id}
              title={entityName(references, row.entityId) + ' · ' + stateText(row, references)}
              lines={[
                chapterName(references, row.validFromChapterId) + ' 起',
                row.validUntilChapterId
                  ? chapterName(references, row.validUntilChapterId) + ' 前结束'
                  : '未设结束章节',
                recordStatusLabel(row.recordStatus),
              ]}
            />
          ))}
        </LedgerSection>
      )}
      <LedgerSection title={`动态状态（${catalog?.entityStates.length ?? 0}）`}>
        {catalog?.entityStates.map((state) => (
          <LedgerRecord
            key={state.id}
            title={`${entityName(references, state.entityId)} · ${state.semanticKind === 'holder' ? '持有人' : authorStateLabel(state.stateKey)}`}
            lines={[
              recordStatusLabel(state.recordStatus),
              stateText(state, references),
              `${chapterName(references, state.validFromChapterId)} → ${chapterName(references, state.validUntilChapterId)}`,
            ]}
          />
        ))}
      </LedgerSection>
      <LedgerSection title={`时间线事件（${catalog?.timelineEvents.length ?? 0}）`}>
        {catalog?.timelineEvents.map((event) => (
          <LedgerRecord
            key={event.id}
            title={event.title}
            lines={[
              recordStatusLabel(event.status),
              `${event.startValue} → ${event.endValue ?? event.startValue} · ${timelinePrecisionLabel(event.precision)}`,
              event.chapterId ? chapterName(references, event.chapterId) : '',
              event.locationId ? entityName(references, event.locationId) : '',
              event.description,
            ]}
          />
        ))}
      </LedgerSection>
      <LedgerSection title={`知情状态（${catalog?.knowledgeStates.length ?? 0}）`}>
        {catalog?.knowledgeStates.map((state) => (
          <LedgerRecord
            key={state.id}
            title={`${entityName(references, state.characterId)} · ${state.informationKey}`}
            lines={[
              knowledgeStatusLabel(state.knowledgeStatus),
              recordStatusLabel(state.recordStatus),
              chapterName(references, state.validFromChapterId) + ' 起',
              state.notes,
            ]}
          />
        ))}
      </LedgerSection>
      <LedgerSection title={`人物关系（${catalog?.relationships.length ?? 0}）`}>
        {catalog?.relationships.map((relationship) => (
          <LedgerRecord
            key={relationship.id}
            title={`${entityName(references, relationship.fromCharacterId)} → ${entityName(references, relationship.toCharacterId)}`}
            lines={[
              `${relationship.category} · ${relationship.label}`,
              recordStatusLabel(relationship.recordStatus),
              `${chapterName(references, relationship.validFromChapterId)} → ${chapterName(references, relationship.validUntilChapterId)}`,
            ]}
          />
        ))}
      </LedgerSection>
    </div>
  );
}

export function holderHistory(catalog: ContinuityCatalog, references: CanonAuthorReferences) {
  const order = new Map(references.chapters.map((chapter, index) => [chapter.id, index]));
  return catalog.entityStates
    .filter(
      (row) =>
        row.semanticKind === 'holder' &&
        (row.recordStatus === 'current' || row.recordStatus === 'historical'),
    )
    .sort(
      (left, right) =>
        (order.get(left.validFromChapterId) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(right.validFromChapterId) ?? Number.MAX_SAFE_INTEGER) ||
        left.id.localeCompare(right.id),
    );
}
