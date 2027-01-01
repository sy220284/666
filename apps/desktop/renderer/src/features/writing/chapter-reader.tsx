import { useRef, useState } from 'react';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';

interface ReadingChoice {
  id: string;
  title: string;
  finalVersionId: string | null;
}
export function ChapterReader({
  bridge,
  projectId,
  previousId,
}: {
  bridge: RendererBridgeAdapter;
  projectId: string;
  previousId?: string | undefined;
}) {
  const [chapters, setChapters] = useState<ReadingChoice[]>([]);
  const [selected, setSelected] = useState('');
  const [query, setQuery] = useState('');
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const request = useRef(0);
  async function read(chapter: ReadingChoice, final: boolean) {
    const ticket = ++request.current;
    setSelected(chapter.id);
    setText('');
    setStatus('正在读取…');
    try {
      const versionId = final ? chapter.finalVersionId : null;
      const result = versionId
        ? await bridge.version.get(
            { projectId, chapterId: chapter.id, versionId },
            { mode: 'share' },
          )
        : await bridge.draft.open({ projectId, chapterId: chapter.id }, { mode: 'share' });
      if (ticket !== request.current) return;
      if (result.state !== 'success') {
        setStatus('读取失败，请重试。');
        return;
      }
      setText(result.data.blocks.map((block) => block.text).join('\n\n'));
      setStatus(chapter.title + (versionId ? ' · 定稿' : ' · 已保存稿'));
    } catch {
      if (ticket === request.current) setStatus('暂时无法读取，请重试。');
    }
  }
  async function load() {
    const ticket = ++request.current;
    setStatus('正在读取目录…');
    try {
      const result = await bridge.planning.listStructure(projectId, { mode: 'share' });
      if (ticket !== request.current) return;
      if (result.state !== 'success') {
        setStatus('目录读取失败，请重新展开。');
        return;
      }
      const options = result.data.volumes.flatMap((volume) =>
        volume.chapters.map((chapter) => ({
          id: chapter.id,
          title: volume.title + ' · ' + chapter.title,
          finalVersionId: chapter.finalVersionId ?? null,
        })),
      );
      setChapters(options);
      const previous = options.find((item) => item.id === previousId);
      if (previous) await read(previous, true);
      else setStatus('请选择对照章节。');
    } catch {
      if (ticket === request.current) setStatus('目录读取失败，请重新展开。');
    }
  }
  const choice = chapters.find((item) => item.id === selected);
  return (
    <details
      className="writing-assistance__disclosure"
      onToggle={(event) => {
        if (event.currentTarget.open && !chapters.length) void load();
      }}
    >
      <summary>对照阅读</summary>
      <input
        type="search"
        aria-label="筛选对照章节"
        placeholder="搜索卷名或章节名"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <select
        aria-label="对照章节"
        value={selected}
        onChange={(event) => {
          const next = chapters.find((item) => item.id === event.target.value);
          if (next) void read(next, true);
        }}
      >
        <option value="" disabled>
          选择章节
        </option>
        {chapters
          .filter((item) => item.id === selected || item.title.includes(query.trim()))
          .map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
      </select>
      {choice ? (
        <div className="inline-actions">
          <button type="button" onClick={() => void read(choice, false)}>
            已保存稿
          </button>
          <button
            type="button"
            disabled={!choice.finalVersionId}
            onClick={() => void read(choice, true)}
          >
            定稿
          </button>
        </div>
      ) : null}
      <p role="status">{status}</p>
      {text ? (
        <article key={status} className="chapter-reader-text" tabIndex={0} aria-label="对照原文">
          {text}
        </article>
      ) : null}
    </details>
  );
}
