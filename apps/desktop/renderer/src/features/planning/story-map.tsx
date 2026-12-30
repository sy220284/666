import { useState } from 'react';
import type { Chapter, NarrativePlanningCatalog, ProjectStructure } from '@worldforge/contracts';

const roles = {
  plant: '埋设',
  reinforce: '强化',
  partial_reveal: '部分揭示',
  reveal: '揭示',
  reference: '引用',
};

export function chapterMarkers(catalog: NarrativePlanningCatalog) {
  const markers = new Map<string, Set<string>>();
  function add(id: string | null, label: string) {
    if (!id) return;
    const group = markers.get(id) ?? new Set<string>();
    group.add(label);
    markers.set(id, group);
  }
  for (const item of catalog.foreshadowings) {
    const title = item.title + (item.status === 'cancelled' ? '（已取消）' : '');
    for (const link of item.chapterLinks) add(link.chapterId, roles[link.role] + ' · ' + title);
    add(item.revealFromChapterId, '窗口开始 · ' + title);
    add(item.revealByChapterId, '窗口结束 · ' + title);
  }
  for (const arc of catalog.characterArcs) {
    for (const point of arc.milestones) {
      const title = arc.title + ' · ' + point.title;
      add(point.plannedChapterId, '计划 · ' + title);
      add(point.actualChapterId, '实际 · ' + title);
    }
  }
  return markers;
}

export function StoryMap({
  structure,
  catalog,
  select,
  selected,
}: {
  structure: ProjectStructure;
  catalog: NarrativePlanningCatalog;
  select: (chapter: Chapter) => void;
  selected: string | null;
}) {
  const [query, setQuery] = useState('');
  const [linked, setLinked] = useState(false);
  const markers = chapterMarkers(catalog);
  const term = query.trim().toLowerCase();
  const groups = structure.volumes
    .map((volume) => ({
      volume,
      chapters: volume.chapters.filter((chapter) => {
        const labels = markers.get(chapter.id);
        if (linked && !labels) return false;
        return (
          !term ||
          [volume.title, chapter.title, ...(labels ?? [])].some((label) =>
            label.toLowerCase().includes(term),
          )
        );
      }),
    }))
    .filter((group) => group.chapters.length);
  return (
    <div data-story-map>
      <label>
        筛选故事地图
        <input
          type="search"
          value={query}
          placeholder="卷章、伏笔、人物弧光"
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={linked}
          onChange={(event) => setLinked(event.currentTarget.checked)}
        />
        只看有标记的章节
      </label>
      {!groups.length && <p>没有匹配的章节。</p>}
      {groups.map(({ volume, chapters }) => (
        <section key={volume.id}>
          <h3>
            {volume.title} · {chapters.length} 章
          </h3>
          <ol className="compact-list">
            {chapters.map((chapter) => (
              <li key={chapter.id}>
                <button
                  type="button"
                  aria-current={selected === chapter.id ? 'location' : undefined}
                  onClick={() => select(chapter)}
                >
                  {chapter.title}
                  {selected === chapter.id ? ' · 当前章' : ''}
                </button>
                {Array.from(markers.get(chapter.id) ?? []).map((label) => (
                  <span key={label}>{label}</span>
                ))}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
