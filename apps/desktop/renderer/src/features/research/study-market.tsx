import { useState } from 'react';
import {
  StudyFeedSchema,
  type StudyFeed,
  type StudyItem,
  type StudySnapshot,
  type StudyEntry,
  type StudyAction,
} from '@worldforge/contracts';
import {
  cohort,
  newcomerReview,
  sellingPoints,
  signals,
  genreDelta,
  marketChanges,
  bestRanks,
  headings,
  history,
  identity,
  parseBoard,
  summary,
} from './market.js';
import { refOf, type MethodDraft, emptyMethod } from './study-methods.js';

export function StudyMarket({
  items,
  run,
  analyse,
  notice,
  edit,
  openBook,
}: {
  openBook: (id: string) => void;
  items: StudyItem[];
  run: (a: StudyAction) => Promise<boolean>;
  analyse: (i: StudyItem, ranks: number[]) => void;
  notice: (s: string) => void;
  edit: (draft: MethodDraft) => void;
}) {
  const [feed, setFeed] = useState<StudyFeed>('起点新书');
  const [hours, setHours] = useState(24);
  const [raw, setRaw] = useState('');
  const [scope, setScope] = useState({
    platform: '起点',
    channel: '男频',
    list: '新书榜',
    source: '手动导入',
    date: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10),
  });
  const [lookup, search] = useState('');
  const [id, select] = useState('');
  const snapshots = items.flatMap((item) =>
    item.payload.kind === 'snapshot' ? [{ item, data: item.payload }] : [],
  );
  const current = snapshots.find((s) => s.item.id === id) ?? snapshots[0];
  async function submit() {
    try {
      if (await run({ type: 'snapshot', snapshot: parseBoard(raw, scope) })) {
        setRaw('');
        select('');
      }
    } catch {
      notice('无法识别榜单。请检查排名、书名、作者、日期与表头，数字字段仅填数字。');
    }
  }
  return (
    <>
      <section className="feature-card">
        <h3>扫榜中心</h3>
        <div className="button-row">
          <select
            aria-label="公开榜单"
            value={feed}
            onChange={(e) => setFeed(StudyFeedSchema.parse(e.target.value))}
          >
            {StudyFeedSchema.options.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
          <button
            onClick={() =>
              void run({ type: 'fetch', feed }).then((ok) => {
                if (ok) select('');
              })
            }
          >
            读取公开榜单
          </button>
          <label>
            每隔多少小时
            <input
              type="number"
              min={1}
              max={168}
              value={hours}
              onChange={(e) => setHours(Number(e.target.value))}
            />
          </label>
          <button onClick={() => void run({ type: 'watch', feed, interval: hours })}>
            允许定期更新
          </button>
        </div>
        <p>
          授权后，本作品打开且启用网文模式时定期更新，离开研究页后仍会更新。关闭作品即停止。只读取公开页面，不发送作品。番茄榜单出现不可读字符时最多另查五个站内书籍页的公开标题。仅收录可核对条目，晋江与七猫按页面出现顺序记名次。若页面不可用，可手动导入。
        </p>
        {items.map(
          (i) =>
            i.payload.kind === 'watch' && (
              <button key={i.id} onClick={() => void run({ type: 'remove', item: refOf(i) })}>
                停止更新 {i.title} · 每 {i.payload.interval} 小时
                {i.payload.lastFailed ? ' · 上次读取失败' : ''}
              </button>
            ),
        )}
        <details>
          <summary>粘贴表格或导入 CSV、JSON</summary>
          <div className="button-row">
            {['平台', '频道', '榜单', '来源', '日期'].map((name, i) => {
              const k = (['platform', 'channel', 'list', 'source', 'date'] as const)[i]!;
              return (
                <label key={k}>
                  {name}
                  <input
                    type={i === 4 ? 'date' : 'text'}
                    aria-label={name}
                    value={scope[k]}
                    onChange={(e) => setScope({ ...scope, [k]: e.target.value })}
                  />
                </label>
              );
            })}
          </div>
          <p>前三列必填。日期按年、月、日用短横线分隔。{headings.join('，')}</p>
          <input
            type="file"
            accept=".csv,.json,.tsv,.txt"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f && f.size <= 8000000)
                void f
                  .text()
                  .then(setRaw)
                  .catch(() => notice('读取文件失败。'));
              else notice('请选择不超过八兆的表格。');
            }}
          />
          <textarea
            aria-label="榜单内容"
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            rows={5}
          />
          <button disabled={!raw.trim()} onClick={() => void submit()}>
            保存快照
          </button>
        </details>
      </section>
      <details>
        <summary>单书追踪 · 跨期查找上榜记录</summary>
        <input
          aria-label="追踪书名或作者"
          placeholder="输入书名或作者"
          value={lookup}
          onChange={(e) => search(e.target.value)}
        />
        {lookup.trim() &&
          snapshots
            .filter((s) => s.data.entries.some((e) => (e.title + e.author).includes(lookup.trim())))
            .sort((a, b) => b.data.date.localeCompare(a.data.date))
            .map((s) => (
              <p key={s.item.id}>
                <button onClick={() => select(s.item.id)}>{s.item.title}</button>{' '}
                {bestRanks(s.data.entries)
                  .filter((e) => (e.title + e.author).includes(lookup.trim()))
                  .map(
                    (e) =>
                      e.title +
                      ' · ' +
                      e.author +
                      ' 第 ' +
                      e.rank +
                      ' 名 ' +
                      e.metric +
                      (e.value ?? ''),
                  )
                  .join('、')}
              </p>
            ))}
      </details>
      {current ? (
        <>
          <label>
            历史快照
            <select value={current.item.id} onChange={(e) => select(e.target.value)}>
              {snapshots.map((s) => (
                <option key={s.item.id} value={s.item.id}>
                  {s.item.title} · {s.data.entries.length} 本
                </option>
              ))}
            </select>
          </label>
          <Rankings
            key={current.item.id}
            items={items}
            run={run}
            openBook={openBook}
            item={current.item}
            board={current.data}
            all={snapshots.map((s) => s.data)}
            analyse={(r) => analyse(current.item, r)}
            edit={edit}
          />
        </>
      ) : (
        <p>还没有榜单，先获取一份样本。</p>
      )}
    </>
  );
}

function Rankings({
  items,
  run,
  openBook,
  item,
  board,
  all,
  analyse,
  edit,
}: {
  items: StudyItem[];
  run: (a: StudyAction) => Promise<boolean>;
  openBook: (id: string) => void;
  item: StudyItem;
  board: StudySnapshot;
  all: StudySnapshot[];
  analyse: (r: number[]) => void;
  edit: (draft: MethodDraft) => void;
}) {
  const [filter, set] = useState({ query: '', genre: '', level: '', low: '', high: '', after: '' });
  const [group, groupBy] = useState('全部');
  const [target, link] = useState('');
  const [picked, pick] = useState<number[]>([]);
  const { unique, dates, appearances } = history(board, all);
  const match = (e: StudyEntry, date: string) =>
    cohort(e, date, group) &&
    (e.author + e.title + e.tags + e.intro).includes(filter.query) &&
    e.genre.includes(filter.genre) &&
    e.level.includes(filter.level) &&
    (!filter.low || (e.words !== null && e.words >= Number(filter.low))) &&
    (!filter.high || (e.words !== null && e.words <= Number(filter.high))) &&
    (!filter.after || (e.published !== null && e.published >= filter.after));
  const rows = unique.filter((e) => match(e, board.date));
  const sample = rows.filter((e) => picked.includes(e.rank));
  const previous = dates.map((s) => {
    const entries = bestRanks(s.entries);
    const cohortRows = entries.filter((e) => match(e, s.date));
    return {
      date: s.date,
      cohortRows,
      ranks: new Map(entries.map((e) => [identity(e), e.rank])),
      included: new Set(cohortRows.map(identity)),
    };
  });
  const uniqueKeys = new Set(unique.map(identity));
  const changes = previous[0] && marketChanges(rows, previous[0].cohortRows);
  const selected = sample.map((e) => e.rank);
  const stats = summary(sample.length ? sample : rows);
  return (
    <section>
      <p>
        来源 · {board.source} 去重后 {unique.length} 本 符合条件 {rows.length} 本 已选{' '}
        {sample.length} 本
      </p>
      <div className="button-row">
        <label>
          分组观察
          <select
            aria-label="分组观察"
            value={group}
            onChange={(e) => {
              groupBy(e.target.value);
              pick([]);
            }}
          >
            {['全部', '新人作者', '近九十天', '十万字以内', '成熟长篇'].map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        </label>
        <p>
          新人仅按作者等级明示标记。成熟长篇按发布超过九十天且至少三十万字筛选，缺相关资料的作品不计入相应分组。
        </p>
        {['书名、作者或简介', '分类', '作者等级', '最低字数', '最高字数', '发布不早于'].map(
          (name, i) => {
            const key = (['query', 'genre', 'level', 'low', 'high', 'after'] as const)[i]!;
            return (
              <label key={key}>
                {name}
                <input
                  aria-label={name}
                  value={filter[key]}
                  type={i === 5 ? 'date' : i >= 3 ? 'number' : 'text'}
                  onChange={(e) => {
                    set({ ...filter, [key]: e.target.value });
                    pick([]);
                  }}
                />
              </label>
            );
          },
        )}
      </div>
      <div className="feature-card">
        <details>
          <summary>新人市场 · 全部筛选结果</summary>
          {newcomerReview(rows, board.date, previous[0]?.cohortRows).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </details>
        <h3>{sample.length ? '选中样本' : '筛选范围'} · 题材与竞争分布</h3>
        <p>{stats.join(' ')}</p>
        {signals(sample.length ? sample : rows).map((x) => (
          <p key={x}>{x}</p>
        ))}
        {changes && (
          <details>
            <summary>
              两期筛选结果 · 连续出现 {changes.retained} 本 · 仅本期 {changes.added} 本 · 仅上期{' '}
              {changes.missing.length} 本
            </summary>
            <p>
              连续出现作品中，上升 {changes.rising} 本、持平 {changes.unchanged} 本、下降{' '}
              {changes.falling} 本。仅在一期出现可能源于筛选或采集范围变化。
            </p>
            {changes.missing.map((entry) => (
              <p key={identity(entry)}>
                上期第 {entry.rank} 名 · {entry.title} · {entry.author} ·{' '}
                {uniqueKeys.has(identity(entry)) ? '本期不在筛选范围' : '本期未采到'}
              </p>
            ))}
          </details>
        )}
        {previous[0] && (
          <p>
            同范围分类数量变化（上期 → 本期，不限勾选） {genreDelta(rows, previous[0].cohortRows)}
          </p>
        )}
        {(sample.length || rows.length) < 5 && <p>样本偏少，优先核对个例。</p>}
        {dates.length ? (
          <details>
            <summary>同平台、同频道、同榜历史分布 · {dates.length} 期</summary>
            {previous.map((s) => (
              <p key={s.date}>
                {s.date} · {s.cohortRows.length} 本 · {summary(s.cohortRows).join(' ')}
              </p>
            ))}
          </details>
        ) : (
          <p>只有一期可比样本，暂不判断趋势。</p>
        )}
        <p>名次变化对比上期相同筛选范围。新出现仅指上期样本中未找到。热度按指标分别统计。</p>
      </div>
      <div className="button-row">
        <button onClick={() => pick(rows.slice(0, 100).map((e) => e.rank))}>勾选前百本</button>
        <button onClick={() => pick([])}>清空</button>
        <button disabled={!sample.length} onClick={() => analyse(selected)}>
          分析已选作品
        </button>
        <button
          disabled={!sample.length}
          onClick={() =>
            edit({
              item: null,
              title: '选题研究 · ' + board.list,
              commercial: true,
              method: {
                ...emptyMethod,
                category: '原创选题',
                origin: refOf(item),
                evidence: (
                  item.title +
                  ' · 名次 ' +
                  selected.join('、') +
                  ' · ' +
                  stats.join(' ')
                ).slice(0, 600),
              },
            })
          }
        >
          用样本构思选题
        </button>
      </div>
      <section className="feature-card">
        <h3>从样本到参考书</h3>
        <p>勾选一本样本并匹配已导入的授权文本。此处只建立关联，不下载作品或修改正文。</p>
        <select aria-label="关联参考书" value={target} onChange={(e) => link(e.target.value)}>
          <option value="">选择参考书</option>
          {items.map(
            (i) =>
              i.payload.kind === 'book' &&
              !i.payload.own && (
                <option key={i.id} value={i.id}>
                  {i.title}
                </option>
              ),
          )}
        </select>
        <button
          disabled={!target || selected.length !== 1}
          onClick={() => {
            const book = items.find((i) => i.id === target);
            if (book && selected.length === 1)
              void run({
                type: 'benchmark',
                book: refOf(book),
                rank: selected[0]!,
                snapshot: refOf(item),
              });
          }}
        >
          确认关联
        </button>
        {items.map((i) => {
          const t = i.payload;
          if (t.kind !== 'benchmark' || t.snapshot.id !== item.id) return null;
          return (
            <p key={i.id}>
              第{t.rank}名 · {i.title} → {items.find((b) => b.id === t.bookId)?.title}{' '}
              <button onClick={() => openBook(t.bookId)}>进入拆书</button>
              <button onClick={() => void run({ type: 'remove', item: refOf(i) })}>解除关联</button>
            </p>
          );
        })}
      </section>
      <table>
        <thead>
          <tr>
            <th>名次</th>
            <th>作品与简介</th>
            <th>类型与规模</th>
            <th>同日其他榜单</th>
            <th>名次变化</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => {
            const key = identity(e),
              last = previous[0]?.ranks.get(key);
            return (
              <tr key={key}>
                <td>
                  <label>
                    <input
                      type="checkbox"
                      checked={picked.includes(e.rank)}
                      disabled={picked.length >= 100 && !picked.includes(e.rank)}
                      onChange={(ev) =>
                        pick(
                          ev.target.checked
                            ? [...picked, e.rank]
                            : picked.filter((n) => n !== e.rank),
                        )
                      }
                    />
                    {e.rank}
                  </label>
                </td>
                <td>
                  <details>
                    <summary>
                      {e.title} · {e.author}
                    </summary>
                    {e.intro || '无简介'}
                    <p>书名与简介的卖点线索 · 仅核对明示词</p>
                    {sellingPoints(e).map((line) => (
                      <p key={line}>{line}</p>
                    ))}
                    <p>
                      {e.tags} {e.published} {e.level}
                    </p>
                    <p>{e.url}</p>
                    {previous.map((s) => (
                      <span key={s.date}>
                        {s.date} · {s.ranks.get(key) ?? '未采到'}
                        {s.ranks.has(key) && !s.included.has(key) && '（不在筛选范围）'}
                      </span>
                    ))}
                  </details>
                </td>
                <td>
                  {e.genre} {e.words === null ? '' : e.words + ' 字'} {e.metric} {e.value}
                </td>
                <td>{[...(appearances.get(key) ?? [])].join('、') || '—'}</td>
                <td>
                  {!previous.length
                    ? '—'
                    : !last
                      ? '新出现'
                      : !previous[0]?.included.has(key)
                        ? '上期不在筛选范围'
                        : last === e.rank
                          ? '持平'
                          : last > e.rank
                            ? '上升 ' + (last - e.rank)
                            : '下降 ' + (e.rank - last)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
