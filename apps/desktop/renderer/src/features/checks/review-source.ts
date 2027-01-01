import type { Chapter } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorSelect } from '../../runtime/author-dialog.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
export async function chooseReviewVersion(
  bridge: RendererBridgeAdapter,
  projectId: string,
  chapter: Chapter,
  source: 'final' | 'draft' | 'history',
  notice: (message: string) => void,
): Promise<string | null> {
  if (source === 'final') return chapter.finalVersionId;
  const stop = (message: string) => {
    notice(message);
    return null;
  };
  try {
    const list = await bridge.version.list(projectId, chapter.id, { mode: 'share' });
    if (list.state !== 'success') return stop('历史版本暂时无法读取，未启动检查。');
    if (source === 'history') {
      if (!list.data.versions.length) return stop('本章还没有历史版本，可改选当前已保存稿。');
      const selected = await authorSelect({
        title: '检查哪个版本？',
        options: list.data.versions.map((item) => ({
          value: item.versionId,
          label: item.title,
          description: `保存序号 ${item.sourceRevision} · ${item.wordCount} 字`,
        })),
      });
      return selected && list.data.versions.some((item) => item.versionId === selected)
        ? selected
        : stop('已取消检查。');
    }
    const current = await bridge.draft.open({ projectId, chapterId: chapter.id });
    if (current.state !== 'success') return stop('当前稿读取失败，未启动检查。');
    const draft = current.data;
    if (!draft.blocks.some((block) => block.text.trim())) return stop('本章还没有正文。');
    const existing = list.data.versions.find(
      (item) => item.sourceDraftId === draft.draftId && item.sourceRevision === draft.revision,
    );
    if (existing) return existing.versionId;
    const saved = await bridge.version.create({
      projectId,
      chapterId: chapter.id,
      draftId: draft.draftId,
      baseRevision: draft.revision,
      versionType: 'manual',
      title: `检查留档 · 保存序号 ${draft.revision}`,
      description: '检查前自动留存的已保存稿',
      label: '检查留档',
      parentVersionId: null,
      sourceCandidateId: null,
    });
    if (saved.state !== 'success')
      return stop(saved.state === 'failure' ? authorErrorSummary(saved.error) : '已取消检查。');
    return saved.data.versionId;
  } catch {
    return stop('暂时无法读取检查版本，请重试。');
  }
}
