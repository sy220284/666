import { useEffect, useState } from 'react';
import type { ReplacePlan } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';

interface Match {
  label: string;
  target: AuthorNavigationTarget;
}
interface Props {
  bridge: RendererBridgeAdapter;
  plan: ReplacePlan;
  onNavigate: (target: AuthorNavigationTarget) => void;
}

export function RenameReview({ bridge, plan, onNavigate }: Props) {
  const [links, setLinks] = useState<Match[]>([]);
  const [status, setStatus] = useState('正在核对人物卡与定稿…');
  useEffect(() => {
    const controller = new AbortController();
    const { projectId, query, matchCase } = plan;
    const normalized = (value: string) => (matchCase ? value : value.toLowerCase());
    const term = normalized(query);
    const contains = (value: string) => normalized(value).includes(term);
    const review = async () => {
      const options = { mode: 'share' as const, signal: controller.signal };
      const [entities, narrative, versions] = await Promise.all([
        bridge.canon.list({ projectId, includeArchived: false }, options),
        bridge.narrativePlanning.list(
          { projectId, includeResolved: true, query: '', referenceChapterId: null },
          options,
        ),
        bridge.textIo.listExportVersions(projectId, options),
      ]);
      if (controller.signal.aborted) return;
      const matches: Match[] = [];
      let partial =
        entities.state !== 'success' ||
        narrative.state !== 'success' ||
        versions.state !== 'success';
      let count = 0;
      if (entities.state === 'success') {
        for (const person of entities.data.entities) {
          const same =
            person.entityType === 'character' &&
            [person.name, ...person.aliases].some((name) => normalized(name) === term);
          if (same) count++;
          if (
            same ||
            [
              person.name,
              ...person.aliases,
              person.summary,
              ...person.facts.map((f) => f.description + JSON.stringify(f.value)),
            ].some(contains)
          )
            matches.push({
              label: (same ? '同名或别名人物 · ' : '设定 · ') + person.name,
              target: { type: 'entity', projectId, entityId: person.id, query },
            });
        }
      }
      if (narrative.state === 'success')
        for (const item of narrative.data.foreshadowings) {
          if (contains(item.title) || contains(item.description))
            matches.push({
              label: '伏笔 · ' + item.title,
              target: {
                type: 'foreshadowing',
                projectId,
                foreshadowingId: item.id,
                chapterId: item.revealFromChapterId ?? item.chapterLinks[0]?.chapterId ?? null,
                query,
              },
            });
        }
      const chapters = new Set(plan.items.map((item) => item.chapterId));
      if (versions.state === 'success')
        for (const version of versions.data.versions) {
          if (chapters.has(version.chapterId) && version.finalized)
            matches.push({
              label: '比较定稿 · ' + version.chapterTitle,
              target: {
                type: 'version',
                projectId,
                chapterId: version.chapterId,
                versionId: version.versionId,
                query: null,
              },
            });
        }
      for (const chapterId of chapters) {
        if (controller.signal.aborted) return;
        const scenes = await bridge.planning.listSceneBeats({ projectId, chapterId }, options);
        if (scenes.state !== 'success') {
          partial = true;
          continue;
        }
        for (const beat of scenes.data.beats) {
          if ([beat.title, beat.goal, beat.coreConflict, beat.expectedResult].some(contains))
            matches.push({
              label: '场景 · ' + beat.title,
              target: { type: 'scene-beat', projectId, chapterId, sceneBeatId: beat.id },
            });
        }
      }
      if (controller.signal.aborted) return;
      setStatus(
        (entities.state === 'success' ? '同名或别名人物 ' + count + ' 张。' : '人物卡未能核对。') +
          '已检查设定、伏笔及命中章节的场景和定稿入口。' +
          (partial ? '部分资料未能读取，请手动复查。' : ''),
      );
      setLinks(matches);
    };
    void review().catch(() => {
      if (!controller.signal.aborted) setStatus('关联资料暂时无法核对，请使用下方查找入口。');
    });
    return () => controller.abort();
  }, [bridge, plan]);
  return (
    <div data-rename-review>
      <p role="status">{status}</p>
      <div className="inline-actions">
        {links.map(({ target, label }, index) => (
          <button type="button" key={index} onClick={() => onNavigate(target)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
