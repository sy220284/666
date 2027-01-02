import { chapterPacing, comparisons, reportGroups } from './study-guides.js';
import { TraceBoard, TraceEditor } from './study-traces.js';
import { useState } from 'react';
import type { StudyItem, StudyReport, StudyAction, StudyResponse } from '@worldforge/contracts';
import { emptyMethod, refOf, type MethodDraft } from './study-methods.js';
import { counts } from './market.js';

export function StudyCompare({ items }: { items: StudyItem[] }) {
  const [ids, set] = useState<string[]>([]);
  const [query, filter] = useState('');
  const [group, selectGroup] = useState('');
  const groups = reportGroups(items, ids);
  const active = groups.find(([key]) => key === group) ?? groups[0];
  const books = items.filter((i) => i.payload.kind === 'book');
  const ignored = new Set(
    items.flatMap((x) =>
      x.payload.kind === 'trace' && x.payload.decision === '忽略'
        ? [x.payload.origin.id + ':' + x.payload.index]
        : [],
    ),
  );
  const rows = books
    .filter((i) => ids.includes(i.id))
    .map((i) => {
      const reports = items.flatMap((x) =>
        x.payload.kind === 'report' &&
        x.payload.origin.id === i.id &&
        x.payload.analysisKey === active?.[0] &&
        !x.payload.material
          ? [{ ...x.payload, reportId: x.id }]
          : [],
      );
      const byPart = new Map<string, StudyReport & { reportId: string }>();
      for (const r of reports)
        if (!byPart.has(r.ordinal + '-' + r.part)) byPart.set(r.ordinal + '-' + r.part, r);
      const sequence = [...byPart.values()].sort(
        (a, b) => a.ordinal - b.ordinal || a.part - b.part,
      );
      const found = sequence.flatMap((r) =>
        r.findings
          .filter(
            (f, index) =>
              !ignored.has(r.reportId + ':' + index) && (f.angle + f.observation).includes(query),
          )
          .map((f) => ({ ...f, n: r.ordinal, part: r.part })),
      );
      return { i, sequence, found, pacing: chapterPacing(sequence) };
    });
  const angles = [...new Set(rows.flatMap((r) => r.found.map((f) => f.angle)))];
  return (
    <section>
      <h3>多书对照与自己的作品复盘</h3>
      <p>
        按相同模式、深度、连接设置与关注点对照，排除作者已忽略的标记。情绪值为正负提示字数量差，只用于定位原文。仅在有覆盖的范围内比较。
      </p>
      {books.map((i) => (
        <label key={i.id}>
          <input
            type="checkbox"
            checked={ids.includes(i.id)}
            onChange={(e) => set(e.target.checked ? [...ids, i.id] : ids.filter((x) => x !== i.id))}
          />
          {i.title}
        </label>
      ))}
      {active && (
        <label>
          对照依据
          <select
            aria-label="对照依据"
            value={active[0]}
            onChange={(e) => selectGroup(e.target.value)}
          >
            {groups.map(([key, g], index) => (
              <option key={key} value={key}>
                第{index + 1}组 · {g.label} · {g.sources.size} 本
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        按分析维度或观察筛选
        <input value={query} onChange={(e) => filter(e.target.value)} />
      </label>
      {rows
        .filter((row) => !row.sequence.length)
        .map((row) => (
          <p key={row.i.id}>{row.i.title} · 没有同组报告，请先用相同设置分析该作品。</p>
        ))}
      {rows.filter((row) => row.sequence.length).length < 2 ? (
        <p>请选择至少两本已有报告的作品，并确保至少两本使用同一组分析设置。</p>
      ) : (
        <>
          <p>
            同组有报告的作品共同标记 ·{' '}
            {angles
              .filter((a) =>
                rows
                  .filter((r) => r.sequence.length)
                  .every((r) => r.found.some((f) => f.angle === a)),
              )
              .join('、') || '暂无'}
          </p>
          <p>
            按全书章节数折算首次标记位置。分析范围不完整时，缺少标记不能说明缺少情节。可在研究报告记录采纳、忽略或有意设计。
          </p>
          {comparisons(rows, angles).map((c) => (
            <details key={c.a}>
              <summary>
                {c.a} · 参考区间 {c.range.length ? c.range.join('–') + '%' : '无'} · 未见标记{' '}
                {c.missing.join('、') || '无'}
              </summary>
              {c.points.map((p, k) => (
                <p key={k}>
                  {p.title} ·{' '}
                  {p.first
                    ? '第' +
                      p.first.n +
                      '章（' +
                      p.percent +
                      '%）「' +
                      p.first.quote +
                      '」 · ' +
                      p.first.mechanism +
                      (p.gap ? '（前文分析有空缺，不计入区间）' : '')
                    : '缺少证据'}
                </p>
              ))}
              {c.advice.map((v, k) => (
                <p key={k}>{v}</p>
              ))}
            </details>
          ))}
          <table>
            <thead>
              <tr>
                <th>维度</th>
                {rows.map((r) => (
                  <th key={r.i.id}>{r.i.title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th>覆盖</th>
                {rows.map((r) => (
                  <td key={r.i.id}>
                    {new Set(r.sequence.map((x) => x.ordinal)).size} 章 ·{' '}
                    {counts(r.found.map((f) => f.angle))}
                  </td>
                ))}
              </tr>
              <tr>
                <th>章节节奏</th>
                {rows.map((r) => (
                  <td key={r.i.id}>
                    <details>
                      <summary>按章合并已分析批次 · {r.pacing.length} 章</summary>
                      {r.pacing.map((p) => (
                        <p key={p.ordinal}>
                          第{p.ordinal}章 · {p.parts} 批 · {p.length} 字符 · 对白约 {p.dialogue}% ·
                          每千字符转折提示 {p.turnsPerThousand} 处 · 问号 {p.suspense} 个
                        </p>
                      ))}
                    </details>
                  </td>
                ))}
              </tr>
              <tr>
                <th>情绪变化</th>
                {rows.map((r) => (
                  <td key={r.i.id}>
                    {r.pacing.map((x) => '第' + x.ordinal + '章 ' + x.emotion).join(' → ')}
                  </td>
                ))}
              </tr>
              {angles.map((a) => (
                <tr key={a}>
                  <th>{a}</th>
                  {rows.map((r) => {
                    const matches = r.found.filter((f) => f.angle === a);
                    return (
                      <td key={r.i.id}>
                        {matches.length ? (
                          <details>
                            <summary>
                              首次标记在第 {matches[0]?.n} 章 · 共 {matches.length} 处
                            </summary>
                            {matches.map((f, k) => (
                              <p key={k}>
                                第 {f.n} 章 · {f.observation}「{f.quote}」{f.mechanism}
                              </p>
                            ))}
                          </details>
                        ) : r.sequence.length ? (
                          '未见标记'
                        ) : (
                          '没有同组报告'
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

export function StudyReports({
  items,
  edit,
  read,
  remove,
}: {
  items: StudyItem[];
  edit: (d: MethodDraft) => void;
  read: (a: StudyAction) => Promise<StudyResponse | null>;
  remove: (i: StudyItem) => void;
}) {
  const [id, set] = useState('');
  const [editing, activate] = useState('');
  const [page, go] = useState(0);
  const [source, show] = useState('');
  const list = items.filter(
    (i) => i.payload.kind === 'report' && (!id || i.payload.origin.id === id),
  );
  const p = Math.min(page, Math.max(0, Math.ceil(list.length / 12) - 1));
  async function locate(r: StudyReport, offset: number, quote: string) {
    const c = r.material
      ? null
      : (await read({ type: 'read', book: r.origin, ordinal: r.ordinal }))?.chapter;
    const text = c?.body ?? r.material;
    const start = c ? offset : offset - r.sampleStart;
    if ((c && c.digest !== r.digest) || text.slice(start, start + quote.length) !== quote) {
      show('未能核对出处，请重新分析。');
      return;
    }
    show(
      (c?.title ?? '本批材料') +
        ' · 第 ' +
        (offset + 1) +
        ' 字起\n' +
        text.slice(Math.max(0, start - 100), start) +
        '【' +
        quote +
        '】' +
        text.slice(start + quote.length, start + quote.length + 100),
    );
  }
  return (
    <section>
      <h3>拆书与市场报告 · {list.length} 份</h3>
      <div className="button-row">
        <select
          aria-label="报告来源"
          value={id}
          onChange={(e) => {
            set(e.target.value);
            go(0);
            show('');
          }}
        >
          <option value="">全部来源</option>
          {items
            .filter((i) => ['book', 'snapshot'].includes(i.payload.kind))
            .map((i) => (
              <option key={i.id} value={i.id}>
                {i.title}
              </option>
            ))}
        </select>
        <button disabled={!p} onClick={() => go(p - 1)}>
          上一页
        </button>
        <button disabled={(p + 1) * 12 >= list.length} onClick={() => go(p + 1)}>
          下一页
        </button>
      </div>
      <TraceBoard items={items} book={id} remove={remove} locate={locate} />
      {source && (
        <p role="status" className="feature-card">
          {source}
        </p>
      )}
      {list.slice(p * 12, p * 12 + 12).map((i) => {
        const r = i.payload;
        if (r.kind !== 'report') return null;
        return (
          <details key={i.id}>
            <summary>
              {i.title} · {r.model}
              {i.commercial ? ' · 网文' : ''}
            </summary>
            <p>
              {r.focus} · {r.length} 字符{' '}
              {r.material
                ? ''
                : ' · 对白占比 ' +
                  r.dialogue +
                  '% · 转折词 ' +
                  r.turns +
                  ' 处 · 问号 ' +
                  r.suspense +
                  ' 个 · 情绪字差 ' +
                  r.emotion}
            </p>
            {r.findings.map((f, k) => (
              <article className="feature-card" key={k}>
                <strong>{f.angle}</strong>
                {!r.material && (
                  <button onClick={() => activate(editing === i.id + k ? '' : i.id + k)}>
                    记录线索与复盘
                  </button>
                )}
                {editing === i.id + k && (
                  <TraceEditor
                    item={i}
                    report={r}
                    index={k}
                    previous={items.find(
                      (x) =>
                        x.payload.kind === 'trace' &&
                        x.payload.origin.id === i.id &&
                        x.payload.index === k,
                    )}
                    send={read}
                  />
                )}
                <p>{f.observation}</p>
                <button onClick={() => void locate(r, f.offset, f.quote)}>核对「{f.quote}」</button>
                <p>{f.mechanism}</p>
                <p>
                  {f.risk} {f.variation}
                </p>
                <button
                  onClick={() =>
                    edit({
                      item: null,
                      title: f.angle,
                      commercial: i.commercial,
                      method: {
                        ...emptyMethod,
                        category: f.angle,
                        mechanism: f.mechanism,
                        risks: f.risk,
                        variants: f.variation,
                        origin: refOf(i),
                        evidence: i.title + ' · ' + (f.offset + 1) + ' · ' + r.digest,
                      },
                    })
                  }
                >
                  提炼为方法或原创选题
                </button>
              </article>
            ))}
            <button onClick={() => remove(i)}>移除报告</button>
          </details>
        );
      })}
    </section>
  );
}
