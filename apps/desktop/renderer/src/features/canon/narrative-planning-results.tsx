import type { NarrativePlanningCatalog } from '@worldforge/contracts';

import {
  authorAttentionLabel,
  authorCharacterArcStatusLabel,
  authorForeshadowingStatusLabel,
} from '../../presentation/author-value-format.js';
import {
  arcTypeLabel,
  chapterName,
  entityName,
  type CanonAuthorReferences,
} from './canon-author-fields.js';
import { LedgerRecord, LedgerSection } from './canon-panel-shared.js';

function warningLabel(warning: string): string {
  switch (warning) {
    case 'Reveal window has passed.':
      return '已超过计划回收窗口。';
    case 'Reveal window is active.':
      return '已进入计划回收窗口。';
    case 'Reveal window has not started.':
      return '尚未进入计划回收窗口，不宜提前揭示。';
    case 'Planned chapter has passed.':
      return '已超过计划章节。';
    case 'Milestone is due in this chapter.':
      return '本章计划完成人物成长节点。';
  }
  const prefixes = [
    ['Waiting for milestone: ', '尚需完成前置成长节点：'],
    ['Milestone occurs in a later chapter: ', '前置成长节点发生在后续章节：'],
    ['Timeline event is archived: ', '前置时间线事件已归档：'],
    ['Timeline event has no chapter anchor: ', '前置时间线事件未关联章节：'],
    ['Waiting for timeline event: ', '前置时间线事件尚未发生：'],
  ] as const;
  for (const [prefix, translated] of prefixes) {
    if (warning.startsWith(prefix)) return translated + warning.slice(prefix.length);
  }
  const relation = /^(depends_on|blocks): (.*) \(([^()]*)\)$/u.exec(warning);
  if (relation) {
    const [, kind, title, status] = relation;
    return `${kind === 'depends_on' ? '依赖伏笔' : '阻塞伏笔'}：${title}（${authorForeshadowingStatusLabel(status ?? '')}）`;
  }
  return warning;
}

export function NarrativePlanningResults({
  catalog,
  references,
}: {
  readonly catalog: NarrativePlanningCatalog | null;
  readonly references: CanonAuthorReferences;
}) {
  return (
    <div className="ledger-grid" data-narrative-planning-results>
      <LedgerSection title={`伏笔（${catalog?.foreshadowings.length ?? 0}）`}>
        {catalog?.foreshadowings.map((item) => (
          <LedgerRecord
            key={item.id}
            title={item.title}
            lines={[
              authorForeshadowingStatusLabel(item.status),
              item.revealFromChapterId
                ? `最早：${chapterName(references, item.revealFromChapterId)}`
                : '',
              item.revealByChapterId
                ? `最晚：${chapterName(references, item.revealByChapterId)}`
                : '',
              item.description,
              item.attention !== 'none' ? authorAttentionLabel(item.attention) : '',
              ...item.warnings.map(warningLabel),
            ]}
          />
        ))}
      </LedgerSection>
      <LedgerSection title={`人物弧光（${catalog?.characterArcs.length ?? 0}）`}>
        {catalog?.characterArcs.map((arc) => (
          <article className="ledger-record" key={arc.id}>
            <h4>{arc.title}</h4>
            <p>
              {authorCharacterArcStatusLabel(arc.status)} · {arcTypeLabel(arc.arcType)} ·{' '}
              {entityName(references, arc.characterId)}
            </p>
            <p>{arc.authorIntent}</p>
            {arc.milestones.map((milestone) => (
              <div className="ledger-subrecord" key={milestone.id}>
                <strong>{milestone.title}</strong>
                <span>
                  {milestone.status === 'hit'
                    ? '已命中'
                    : milestone.status === 'skipped'
                      ? '已跳过'
                      : '待命中'}{' '}
                  ·{' '}
                  {milestone.actualChapterId
                    ? chapterName(references, milestone.actualChapterId)
                    : '尚未确认章节'}
                </span>
                {milestone.plannedChapterId && (
                  <span>计划章节：{chapterName(references, milestone.plannedChapterId)}</span>
                )}
                {milestone.attention !== 'none' && (
                  <span>{authorAttentionLabel(milestone.attention)}</span>
                )}
                {milestone.warnings.map((warning) => (
                  <p key={warning}>{warningLabel(warning)}</p>
                ))}
              </div>
            ))}
          </article>
        ))}
      </LedgerSection>
    </div>
  );
}
