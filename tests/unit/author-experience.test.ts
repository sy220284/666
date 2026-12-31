import { describe, it, expect } from 'vitest';
import { affectedWindows } from '../../apps/desktop/renderer/src/features/structure/move-window-review.js';
import { peopleAt } from '../../apps/desktop/renderer/src/features/writing/character-peek.js';
import {
  previewKey,
  publicationChecks,
  publicationOrder,
} from '../../apps/desktop/renderer/src/features/data-tools/publication-preview.js';

describe('author reading and publication checks', () => {
  it('identifies moved reveals and newly crossed windows', () => {
    const item = {
      id: 'one',
      projectId: 'p',
      title: '铜铃',
      description: '',
      status: 'planned' as const,
      revealFromChapterId: 'b',
      revealByChapterId: 'c',
      chapterLinks: [],
      relations: [],
      attention: 'none' as const,
      warnings: [],
      createdAt: '',
      updatedAt: '',
    };
    const start = ['a', 'b', 'c', 'd'];
    expect(affectedWindows(start, ['b', 'a', 'c', 'd'], 'a', [item])[0]?.text).toContain(
      '揭示前 → 揭示期内',
    );
    expect(affectedWindows(start, ['a', 'c', 'b', 'd'], 'b', [item])[0]?.text).toContain(
      '起止顺序倒置',
    );
    expect(affectedWindows(start, start, 'a', [item])).toEqual([]);
  });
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
    const versions = publicationOrder(catalog, new Set(['a', 'c']));
    const key = previewKey('p', versions);
    expect(previewKey('p', [...versions].reverse())).not.toBe(key);
    expect(
      previewKey(
        'p',
        versions.map((v) => ({ ...v, chapterTitle: '更名' })),
      ),
    ).not.toBe(key);
    expect(previewKey('other', versions)).not.toBe(key);
    expect(publicationChecks('来信', '   ')).toEqual(['正文为空']);
    expect(publicationChecks('来信', '铜铃响了。')).toEqual([]);
  });
});
