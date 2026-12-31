import { useEffect, useState } from 'react';
import type { Foreshadowing, ProjectStructure } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';

import { MoveContinuity } from './move-continuity.js';
export function affectedWindows(
  before: string[],
  after: string[],
  moved: string,
  items: readonly Foreshadowing[],
) {
  const old = new Map(before.map((id, index) => [id, index]));
  const next = new Map(after.map((id, index) => [id, index]));
  const position = (index: Map<string, number>, id: string | null, missing: number) =>
    id ? (index.get(id) ?? missing) : missing;
  const side = (index: Map<string, number>, id: string, item: Foreshadowing) => {
    const at = index.get(id);
    if (at === undefined) return '未知';
    if (at < position(index, item.revealFromChapterId, -1)) return '揭示前';
    if (at > position(index, item.revealByChapterId, Infinity)) return '已过期';
    return '揭示期内';
  };
  return items.flatMap((item) => {
    const { revealFromChapterId: from, revealByChapterId: by } = item;
    if (!from && !by) return [];
    const prior = side(old, moved, item);
    const later = side(next, moved, item);
    const invalid = position(next, from, -1) > position(next, by, Infinity);
    if (
      from !== moved &&
      by !== moved &&
      prior === later &&
      !item.chapterLinks.some((link) => link.chapterId === moved)
    )
      return [];
    const range = (index: Map<string, number>) =>
      [from, by]
        .map((id) => (id && index.has(id) ? '第' + (index.get(id)! + 1) + '章' : '不限'))
        .join(' 至 ');
    return [
      {
        id: item.id,
        title: item.title,
        text:
          range(old) +
          ' → ' +
          range(next) +
          ' · 本章' +
          prior +
          ' → ' +
          later +
          (invalid ? ' · 起止顺序倒置，请调整' : ''),
      },
    ];
  });
}
export function MoveWindowReview({
  bridge,
  projectId,
  structure,
  chapterId,
  target,
}: {
  bridge: RendererBridgeAdapter;
  projectId: string;
  structure: ProjectStructure;
  chapterId: string;
  target: string;
}) {
  const [items, setItems] = useState<Foreshadowing[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void bridge.narrativePlanning
      .list(
        { projectId, includeResolved: true, query: '', referenceChapterId: chapterId },
        { mode: 'share' },
      )
      .then((result) => {
        if (!active) return;
        if (result.state === 'success') setItems(result.data.foreshadowings);
        else setFailed(true);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [bridge, chapterId, projectId]);
  const before = structure.volumes.flatMap((v) => v.chapters.map((c) => c.id));
  const after = structure.volumes.flatMap((v) => [
    ...v.chapters.map((c) => c.id).filter((id) => id !== chapterId),
    ...(v.id === target ? [chapterId] : []),
  ]);
  const result = affectedWindows(before, after, chapterId, items ?? []);
  return (
    <aside data-move-window-review>
      {failed ? (
        <p role="alert">无法读取伏笔窗口，请在移动前手动核对。</p>
      ) : !items ? (
        <p>正在核对伏笔窗口…</p>
      ) : (
        <strong>移至目标卷末尾 · 需核对 {result.length} 条伏笔</strong>
      )}
      <MoveContinuity
        bridge={bridge}
        projectId={projectId}
        before={before}
        after={after}
        moved={chapterId}
      />
      <p>按全书顺序计算，移动不会自动改写揭示计划。</p>
      {result.map((row) => (
        <p key={row.id}>
          {row.title} · {row.text}
        </p>
      ))}
    </aside>
  );
}
