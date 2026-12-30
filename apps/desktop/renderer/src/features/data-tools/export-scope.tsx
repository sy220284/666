import type { ExportVersionCatalog } from '@worldforge/contracts';

const chapterStatus = {
  empty: '当前稿为空，未定稿',
  draft: '已有正文，未定稿',
  final: '已定稿',
  revised: '当前稿与定稿的修订记录不同，请核对版本',
};

export function ExportScope({
  catalog,
  selected,
}: {
  readonly catalog: ExportVersionCatalog;
  readonly selected: ReadonlySet<string>;
}) {
  const { chapters, versions } = catalog;
  const included = new Set(
    versions.filter((item) => selected.has(item.versionId)).map((item) => item.chapterId),
  );
  const total = chapters.length;
  const missing = total - included.size;
  const drafts = chapters.filter((item) => item.state === 'draft').length;
  const empty = chapters.filter((item) => item.state === 'empty').length;
  const revised = chapters.filter((item) => item.state === 'revised').length;
  const review = chapters.filter(
    (item) => !included.has(item.chapterId) || item.state === 'revised',
  );
  const counts = `全书 ${total} 章 · 已选 ${included.size} 章 · 未选 ${missing} 章`;
  const pending = `有正文未定稿 ${drafts} 章 · 空白未定稿 ${empty} 章`;
  return (
    <div data-export-scope>
      <p role="status">{counts}</p>
      <p>{`${pending} · 当前稿与定稿修订不同 ${revised} 章`}</p>
      {selected.size > included.size ? <p>同一章节选了多个版本，将分别导出。</p> : null}
      {review.length > 0 ? (
        <details>
          <summary>核对未选章节和定稿变动（{review.length} 章）</summary>
          <ul>
            {review.map((item) => (
              <li key={item.chapterId}>
                <strong>{`${item.volumeTitle} / ${item.chapterTitle}`}</strong>
                {included.has(item.chapterId) ? ' · 已选 · ' : ' · 未选 · '}
                {chapterStatus[item.state]}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
