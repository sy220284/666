import { useState } from 'react';
import type {
  Entity,
  Chapter,
  NarrativePlanningCatalog,
  ProjectStructure,
} from '@worldforge/contracts';

export function viewpointName(id: string | null | undefined, names: ReadonlyMap<string, string>) {
  return !id
    ? '未指定'
    : id === 'omniscient'
      ? '全知'
      : id === 'observer'
        ? '旁观'
        : (names.get(id) ?? '人物待复核');
}
const roles = {
  plant: '埋设',
  reinforce: '强化',
  partial_reveal: '部分揭示',
  reveal: '揭示',
  reference: '引用',
};

export function chapterMarkers(
  catalog: NarrativePlanningCatalog,
  entities: readonly Entity[] = [],
) {
  const markers = new Map<string, Set<string>>();
  function add(id: string | null, label: string) {
    if (!id) return;
    const group = markers.get(id) ?? new Set<string>();
    group.add(label);
    markers.set(id, group);
  }
  const names = new Map(entities.map((e) => [e.id, e.name]));

  for (const item of catalog.foreshadowings) {
    const title = item.title + (item.status === 'cancelled' ? '（已取消）' : '');
    for (const link of item.chapterLinks)
      add(
        link.chapterId,
        roles[link.role] +
          ' · ' +
          title +
          (link.evidence?.freshness === 'stale' ? '（证据待复核）' : ''),
      );
    add(item.revealFromChapterId, '窗口开始 · ' + title);
    add(item.revealByChapterId, '窗口结束 · ' + title);
  }
  for (const arc of catalog.characterArcs) {
    for (const point of arc.milestones) {
      const title = [names.get(arc.characterId), arc.title, point.title]
        .filter(Boolean)
        .join(' · ');
      add(point.plannedChapterId, '计划 · ' + title);
      add(point.actualChapterId, '实际 · ' + title);
    }
  }
  return markers;
}

export function StoryMap({
  entities,
  structure,
  catalog,
  select,
  selected,
}: {
  entities: readonly Entity[];
  structure: ProjectStructure;
  catalog: NarrativePlanningCatalog;
  select: (chapter: Chapter) => void;
  selected: string | null;
}) {
  const [query, setQuery] = useState('');
  const [linked, setLinked] = useState(false);
  const names = new Map(entities.map((e) => [e.id, e.name]));
  const markers = chapterMarkers(catalog, entities);
  const matched = new Map<string, NonNullable<NarrativePlanningCatalog['sceneMatches']>['items']>();
  for (const scene of catalog.sceneMatches?.items ?? []) {
    const chapterScenes = matched.get(scene.chapterId) ?? [];
    chapterScenes.push(scene);
    matched.set(scene.chapterId, chapterScenes);
  }
  const term = query.trim().toLowerCase();
  const groups = structure.volumes
    .map((volume) => ({
      volume,
      chapters: volume.chapters.filter((chapter) => {
        if (catalog.sceneMatches && !matched.has(chapter.id)) return false;
        const labels = markers.get(chapter.id);
        if (linked && !labels && !matched.has(chapter.id)) return false;
        return (
          !term ||
          [
            volume.title,
            chapter.title,
            ...(labels ?? []),
            ...(matched.get(chapter.id) ?? []).map((scene) => scene.title),
          ].some((label) => label.toLowerCase().includes(term))
        );
      }),
    }))
    .filter((group) => group.chapters.length);
  return (
    <div data-story-map>
      {catalog.sceneMatches && (
        <p>
          匹配场景 {catalog.sceneMatches.items.length} 个 · {matched.size}{' '}
          章。选择章节可查看场景卡片。
          {catalog.sceneMatches.truncated
            ? '本页最多展示目录顺序前 500 个场景，后面还有结果。'
            : ''}
        </p>
      )}
      <label>
        筛选故事地图
        <input
          type="search"
          value={query}
          placeholder="卷章、伏笔、人物弧光或已筛选场景"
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
                {matched.get(chapter.id)?.map((scene) =>
                  selected === chapter.id ? (
                    <a key={scene.sceneId} href={'#story-scene-' + scene.sceneId}>
                      定位场景 · {scene.title} · 视角 {viewpointName(scene.viewpoint, names)}
                    </a>
                  ) : (
                    <span key={scene.sceneId}>
                      场景 · {scene.title} · 视角 {viewpointName(scene.viewpoint, names)}
                    </span>
                  ),
                )}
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
