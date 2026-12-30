import { movementImpacts } from '../../apps/desktop/renderer/src/features/structure/move-continuity.js';
import { expect, it } from 'vitest';
import type { ContinuityCatalog, EntityState } from '@worldforge/contracts';
import {
  chapterEntries,
  stateText,
} from '../../apps/desktop/renderer/src/features/canon/continuity-comparison.js';
import { holderHistory } from '../../apps/desktop/renderer/src/features/canon/continuity-results.js';
import { EMPTY_CANON_AUTHOR_REFERENCES } from '../../apps/desktop/renderer/src/features/canon/canon-author-fields.js';

const refs = {
  ...EMPTY_CANON_AUTHOR_REFERENCES,
  chapters: ['z', 'a'].map((id) => ({ id, label: id, finalVersionId: null })),
  entities: ['玉佩', '沈青', '林羽'].map((name, index) => ({
    id: String(index),
    projectId: 'p',
    entityType: index === 0 ? ('item' as const) : ('character' as const),
    name,
    aliases: [],
    summary: '',
    status: 'active' as const,
    archivedAt: null,
    createdAt: '',
    updatedAt: '',
    facts: [],
  })),
};
function holder(
  id: string,
  value: string,
  chapter: string,
  status: EntityState['recordStatus'],
): EntityState {
  return {
    id,
    entityId: '0',
    stateKey: 'holder',
    semanticKind: 'holder',
    value,
    projectId: 'p',
    validFromChapterId: chapter,
    validUntilChapterId: null,
    recordStatus: status,
    evidence: [],
    sourceVersionId: 'version',
    createdAt: '',
    supersededAt: null,
  };
}
function catalog(...entityStates: EntityState[]): ContinuityCatalog {
  return {
    projectId: 'p',
    entityStates,
    knowledgeStates: [],
    relationships: [],
    timelineEvents: [],
  };
}
it('orders transfers by chapter position and excludes invalidated or superseded records', () => {
  const first = holder('before', '1', 'z', 'historical');
  const last = holder('after', '2', 'a', 'current');
  const records = catalog(
    last,
    holder('old', '2', 'z', 'invalid'),
    first,
    holder('discarded', '1', 'a', 'superseded'),
  );
  expect(holderHistory(records, refs)).toEqual([first, last]);
  expect(records.entityStates[0]).toBe(last);
  expect(stateText(first, refs)).toBe('沈青');
  const a = chapterEntries(catalog(first), refs, '0');
  const b = chapterEntries(catalog(last), refs, '0');
  expect([...a.keys()]).toEqual([...b.keys()]);
  expect([...b.values()]).toMatchObject([{ title: '玉佩 · 持有人', value: '林羽', from: 'a' }]);
  expect(chapterEntries(catalog(last), refs, '1').size).toBe(0);
});

it('detects a crossed holder boundary and inverted interval without reviving an invalid record', () => {
  const active = { ...holder('h', '1', 'a', 'historical'), validUntilChapterId: 'c' };
  const data = catalog(active, holder('invalid', '2', 'a', 'invalid'));
  expect(movementImpacts(['a', 'b', 'c'], ['a', 'c', 'b'], 'b', data)).toEqual([
    '物品持有人 · 移动后不再生效',
  ]);
  expect(movementImpacts(['a', 'b', 'c'], ['b', 'c', 'a'], 'a', data)).toEqual([
    '物品持有人 · 生效区间倒置',
  ]);
  expect(movementImpacts(['a', 'b', 'c'], ['a', 'b', 'c'], 'a', data)).toEqual([]);
});
