import { useCallback } from 'react';
import type { ContinuityCatalog } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { authorStateLabel } from '../canon/canon-author-fields.js';

export function movementImpacts(
  before: string[],
  after: string[],
  moved: string,
  catalog: ContinuityCatalog,
) {
  const old = new Map(before.map((id, i) => [id, i]));
  const next = new Map(after.map((id, i) => [id, i]));
  const impacts: string[] = [];
  function precedes(order: Map<string, number>, a: string, b: string) {
    const left = order.get(a),
      right = order.get(b);
    return left === undefined || right === undefined ? null : left < right;
  }
  function changes(a: string, b: string) {
    const was = precedes(old, a, b),
      now = precedes(next, a, b);
    return was !== null && now !== null && was !== now;
  }
  function check(
    record: {
      validFromChapterId: string;
      validUntilChapterId: string | null;
      recordStatus: string;
    },
    label: string,
  ) {
    if (record.recordStatus !== 'current' && record.recordStatus !== 'historical') return;
    const { validFromChapterId: start, validUntilChapterId: end } = record;
    if (end && changes(start, end) && precedes(next, end, start)) {
      impacts.push(label + ' · 生效区间倒置');
      return;
    }
    if (start === moved || end === moved) {
      if (old.get(moved) !== next.get(moved)) impacts.push(label + ' · 生效边界随本章移动');
      return;
    }
    const active = (order: Map<string, number>) =>
      precedes(order, moved, start) === false && (!end || precedes(order, moved, end) === true);
    if (active(old) !== active(next))
      impacts.push(label + (active(next) ? ' · 移动后生效' : ' · 移动后不再生效'));
  }
  for (const row of catalog.entityStates)
    check(row, row.semanticKind === 'holder' ? '物品持有人' : authorStateLabel(row.stateKey));
  for (const row of catalog.knowledgeStates) check(row, '知情 · ' + row.informationKey);
  for (const row of catalog.relationships) check(row, '关系 · ' + row.label);
  const events = new Map(catalog.timelineEvents.map((event) => [event.id, event]));
  for (const event of events.values()) {
    if (!event.chapterId) continue;
    for (const id of event.dependencyIds) {
      const dependency = events.get(id);
      if (
        dependency?.chapterId &&
        changes(dependency.chapterId, event.chapterId) &&
        precedes(next, event.chapterId, dependency.chapterId)
      )
        impacts.push(event.title + ' · 移动后早于前置事件「' + dependency.title + '」');
    }
  }
  return impacts;
}

export function MoveContinuity({
  before,
  after,
  moved,
  bridge,
  projectId,
}: {
  before: string[];
  after: string[];
  moved: string;
  bridge: RendererBridgeAdapter;
  projectId: string;
}) {
  const load = useCallback(
    () =>
      bridge.continuity.list(
        {
          projectId,
          query: '',
          includeHistory: true,
          includeArchivedEvents: false,
          effectiveAtChapterId: null,
        },
        { mode: 'share' },
      ),
    [bridge, projectId],
  );
  const resource = useBridgeQuery('move-continuity:' + projectId, load);
  if (!resource.data)
    return (
      <p>{resource.state === 'loading' ? '正在核对连续性…' : '连续性资料不可用，请手动核对。'}</p>
    );
  const impacts = movementImpacts(before, after, moved, resource.data);
  return impacts.length ? (
    <details open>
      <summary>需复核的连续性记录 · {impacts.length} 项</summary>
      <ul>
        {impacts.map((impact, index) => (
          <li key={index}>{impact}</li>
        ))}
      </ul>
    </details>
  ) : (
    <p>未发现生效区间变化或新增的事件顺序倒置。</p>
  );
}
