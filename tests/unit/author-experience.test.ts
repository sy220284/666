import { describe, it, expect } from 'vitest';
import { peopleAt } from '../../apps/desktop/renderer/src/features/writing/character-peek.js';
import {
  publicationChecks,
  publicationOrder,
} from '../../apps/desktop/renderer/src/features/data-tools/publication-preview.js';

describe('author reading and publication checks', () => {
  it('matches the longest name under the pointer and preserves alias ambiguity', () => {
    const a = { id: '1', name: '沈砚', aliases: ['邮差'] };
    const b = { id: '2', name: '沈砚青', aliases: ['邮差'] };
    expect(peopleAt([a, b], '沈砚青来了', 1)).toEqual([b]);
    expect(peopleAt([a, b], '邮差来了', 0)).toEqual([a, b]);
    expect(peopleAt([a, b], '邮差来了', 2)).toEqual([]);
  });
  it('orders the selected versions like the exported book and flags review items', () => {
    const first = {
      chapterId: 'a',
      volumeTitle: '卷一',
      chapterTitle: '来信',
      state: 'revised' as const,
    };
    const second = { ...first, chapterId: 'b' };
    const base = {
      ...first,
      volumeId: 'v',
      versionTitle: '版本',
      wordCount: 3,
      finalized: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const catalog = {
      projectId: 'p',
      chapters: [first, second],
      versions: [
        { ...base, versionId: 'b' },
        { ...base, versionId: 'a' },
        { ...base, chapterId: 'b', versionId: 'c' },
      ],
    };
    expect(publicationOrder(catalog, new Set(['c', 'b', 'a'])).map((v) => v.versionId)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(publicationChecks('来信', '来信\n待补')).toEqual(['首行与标题重复', '可能有待补标记']);
    expect(publicationChecks('来信', '   ')).toEqual(['正文为空']);
    expect(publicationChecks('来信', '铜铃响了。')).toEqual([]);
  });
});
