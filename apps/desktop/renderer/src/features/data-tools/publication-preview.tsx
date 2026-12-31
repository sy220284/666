import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ExportVersionCatalog, ExportVersionChoice } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';

interface Page {
  readonly version: ExportVersionChoice;
  readonly text: string;
  readonly issues: string[];
}

export function publicationOrder(catalog: ExportVersionCatalog, selected: ReadonlySet<string>) {
  const order = new Map(catalog.chapters.map((item, index) => [item.chapterId, index]));
  return catalog.versions
    .filter((item) => selected.has(item.versionId))
    .sort(
      (a, b) =>
        (order.get(a.chapterId) ?? 0) - (order.get(b.chapterId) ?? 0) ||
        (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) ||
        (a.versionId < b.versionId ? -1 : a.versionId > b.versionId ? 1 : 0),
    );
}
export function publicationChecks(title: string, text: string) {
  const issues: string[] = [];
  if (!text.trim()) issues.push('正文为空');
  if (text.split('\n', 1)[0]?.trim() === title.trim()) issues.push('首行与标题重复');
  if (/待补|待续写|TODO|未完稿/iu.test(text)) issues.push('可能有待补标记');
  if (/[ \t]+\r?\n|\n{4,}/u.test(text)) issues.push('有行尾空白或连续空行');
  return issues;
}

export function PublicationPreview({
  bridge,
  catalog,
  selected,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly catalog: ExportVersionCatalog;
  readonly selected: ReadonlySet<string>;
}) {
  const versions = publicationOrder(catalog, selected);
  return (
    <PreviewPages
      key={previewKey(catalog.projectId, versions)}
      bridge={bridge}
      projectId={catalog.projectId}
      versions={versions}
    />
  );
}

export function previewKey(projectId: string, versions: readonly ExportVersionChoice[]) {
  return JSON.stringify([
    projectId,
    versions.map((v) => [v.chapterId, v.versionId, v.chapterTitle, v.versionTitle, v.wordCount]),
  ]);
}

function PreviewPages({
  bridge,
  projectId,
  versions,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly versions: readonly ExportVersionChoice[];
}) {
  const [pages, setPages] = useState<Page[]>([]);
  const [progress, setProgress] = useState('');
  const [failed, setFailed] = useState(false);
  const current = useRef(0);
  useEffect(
    () => () => {
      current.current++;
    },
    [],
  );
  const load = async () => {
    const ticket = ++current.current;
    const next: Page[] = [];
    setFailed(false);
    try {
      for (const version of versions) {
        setProgress('正在核对 ' + (next.length + 1) + ' / ' + versions.length);
        const { chapterId, versionId, chapterTitle } = version;
        const result = await bridge.version.get(
          { projectId, chapterId, versionId },
          { mode: 'share', requestKey: 'publication:' + versionId },
        );
        if (ticket !== current.current) return;
        if (result.state !== 'success') throw new Error('VERSION_UNAVAILABLE');
        const text = result.data.blocks
          .map((block) => (block.blockType === 'separator' ? '***' : block.text))
          .join('\n\n')
          .trim();
        next.push({ version, text, issues: publicationChecks(chapterTitle, text) });
      }
      setPages(next);
    } catch {
      if (ticket === current.current) setFailed(true);
    } finally {
      if (ticket === current.current) setProgress('');
    }
  };
  return (
    <section className="publication-preview">
      <p>
        所选版本共 {versions.reduce((sum, item) => sum + item.wordCount, 0)} 字 ·
        按卷章顺序，同章多个版本从旧到新。
      </p>
      {pages.length ? (
        <>
          <div className="inline-actions">
            <button type="button" onClick={() => window.print()}>
              打印或另存为 PDF
            </button>
            <button type="button" onClick={() => setPages([])}>
              收起发稿预览
            </button>
          </div>
          <small>如系统提供 PDF 打印机，请在打印窗口选择它。只打印以下标题和正文。</small>
          <div data-publication-content>
            {pages.map(({ version, text, issues }, index) => (
              <details key={version.versionId}>
                <summary>
                  {index + 1} · {version.chapterTitle} · {version.versionTitle} ·{' '}
                  {version.wordCount} 字 {issues.join('、')}
                </summary>
                <pre>{'=== ' + version.chapterTitle + ' ===\n' + text}</pre>
              </details>
            ))}
          </div>
          {createPortal(
            <div className="publication-print">
              {pages.map(({ version, text }) => (
                <article key={version.versionId}>
                  <h1>{version.chapterTitle}</h1>
                  <div>{text}</div>
                </article>
              ))}
            </div>,
            document.body,
          )}
        </>
      ) : (
        <button
          type="button"
          data-preview-publication
          disabled={!!progress}
          onClick={() => void load()}
        >
          {progress || '发稿预览与格式检查'}
        </button>
      )}
      {failed ? <p role="alert">有版本无法读取，请重新核对选择。没有生成部分预览。</p> : null}
    </section>
  );
}
