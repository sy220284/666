import { expect, it } from 'vitest';
import { resolvePreset } from '../../apps/desktop/renderer/src/features/data-tools/publication-presets.js';

it('does not silently substitute missing fixed versions and explicitly reports changed finals', () => {
  const version = {
    volumeId: 'v',
    volumeTitle: '卷',
    chapterId: 'c',
    chapterTitle: '章',
    versionTitle: '新定稿',
    wordCount: 100,
    createdAt: '',
    versionId: 'new',
    finalized: true,
  };
  const catalog = { projectId: 'p', versions: [version], chapters: [] };
  const preset = {
    name: '交稿',
    format: 'epub' as const,
    versionIds: ['old'],
    fileName: '书',
    followFinals: false,
  };
  expect(resolvePreset(preset, catalog).ids).toEqual([]);
  const large = resolvePreset(
    { ...preset, followFinals: true },
    {
      ...catalog,
      versions: Array.from({ length: 1001 }, (_, i) => ({
        ...version,
        chapterId: String(i),
        versionId: 'v' + i,
      })),
    },
  );
  expect(large.ids).toHaveLength(1000);
  expect(large.ids.at(-1)).toBe('v999');
  expect(large.notice).toContain('仅载入首批');
  const changed = resolvePreset({ ...preset, followFinals: true }, catalog);
  expect(changed.ids).toEqual(['new']);
  expect(changed.notice).toContain('变化');
  expect(
    resolvePreset({ ...preset, followFinals: true }, { ...catalog, versions: [] }).ids,
  ).toEqual([]);
});
