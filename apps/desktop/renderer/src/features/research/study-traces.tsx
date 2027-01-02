import { relationships, traceRows, threads } from './study-guides.js';
import { useState } from 'react';
import type { StudyAction, StudyItem, StudyReport, StudyResponse } from '@worldforge/contracts';
import { refOf } from './study-methods.js';

type Trace = Extract<StudyAction, { type: 'trace' }>['trace'];
const labels = {
  thread: '线索名称',
  actor: '人物与关系',
  cause: '前因或前置事件',
  change: '选择、变化和后果',
  comment: '复盘意见与修改效果',
};
export function TraceEditor({
  item,
  report,
  index,
  previous,
  send,
}: {
  item: StudyItem;
  report: StudyReport;
  index: number;
  previous: StudyItem | undefined;
  send: (a: StudyAction) => Promise<StudyResponse | null>;
}) {
  const f = report.findings[index]!;
  const [t, set] = useState<Trace>(
    previous?.payload.kind === 'trace'
      ? previous.payload
      : {
          kind: 'trace',
          origin: refOf(item),
          index,
          thread: f.angle,
          actor: '',
          cause: '',
          change: f.observation,
          phase: '事件',
          storyOrder: report.ordinal,
          emotion: 0,
          ...f.event,
          decision: '待核对',
          comment: '',
        },
  );
  return (
    <div className="feature-card">
      <p>同一线索请用同一名称。故事顺序可用负数表示倒叙，情绪强度从 −5 到 5，零表示中性。</p>
      {Object.entries(labels).map(([k, label]) => (
        <label key={k}>
          {label}
          <input
            aria-label={label}
            maxLength={k === 'thread' ? 240 : 600}
            value={t[k as keyof typeof labels]}
            onChange={(e) => set({ ...t, [k]: e.target.value })}
          />
        </label>
      ))}
      <label>
        阶段
        <select
          aria-label="阶段"
          value={t.phase}
          onChange={(e) => set({ ...t, phase: e.target.value as Trace['phase'] })}
        >
          {[
            '事件',
            '选择',
            '结果',
            '埋设',
            '强化',
            '误导',
            '回收',
            '人物关系',
            '目标',
            '兑现',
            '情绪',
          ].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </label>
      <label>
        故事顺序
        <input
          aria-label="故事顺序"
          type="number"
          value={t.storyOrder}
          onChange={(e) => set({ ...t, storyOrder: Number(e.target.value) })}
        />
      </label>
      <label>
        情绪
        <input
          aria-label="情绪"
          type="range"
          min="-5"
          max="5"
          value={t.emotion}
          onChange={(e) => set({ ...t, emotion: Number(e.target.value) })}
        />
        {t.emotion}
      </label>
      <label>
        作者决定
        <select
          aria-label="作者决定"
          value={t.decision}
          onChange={(e) => set({ ...t, decision: e.target.value as Trace['decision'] })}
        >
          {['待核对', '采纳', '忽略', '有意设计'].map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      </label>
      <button
        disabled={
          !t.thread.trim() || !Number.isInteger(t.storyOrder) || Math.abs(t.storyOrder) > 1000000
        }
        onClick={() =>
          void send({ type: 'trace', item: previous ? refOf(previous) : null, trace: t })
        }
      >
        保存线索与复盘
      </button>
    </div>
  );
}
export function TraceBoard({
  items,
  book,
  remove,
  locate,
}: {
  items: StudyItem[];
  book: string;
  remove: (i: StudyItem) => void;
  locate: (r: StudyReport, offset: number, quote: string) => Promise<void>;
}) {
  const [filter, set] = useState('');
  const [story, order] = useState(false);
  const [verified, restrict] = useState(false);
  const rows = traceRows(items, book, filter, story).filter(
    (x) => !verified || x.t.decision === '采纳' || x.t.decision === '有意设计',
  );
  return (
    <details>
      <summary>因果、人物、伏笔与情绪复盘 · {rows.length}</summary>
      <input
        aria-label="筛选线索"
        placeholder="人物、线索、阶段或作者决定"
        value={filter}
        onChange={(e) => set(e.target.value)}
      />
      <button onClick={() => order(!story)}>{story ? '按叙述顺序' : '按故事顺序'}</button>
      <label>
        <input type="checkbox" checked={verified} onChange={(e) => restrict(e.target.checked)} />
        仅看采纳与有意设计
      </label>
      <p>
        已忽略的记录仅供回查。按筛选范围内的叙述顺序，每次回收对应最近一次埋设，兑现对应最近一个目标。
        同一伏笔的后续提示请标作强化。
      </p>
      <details>
        <summary>人物与关系演变</summary>
        <p>按相同的人物与关系名称串联不同线索。事件顺序随上方时间线切换。</p>
        {relationships(rows).map(({ key, group, first }) => (
          <details key={key}>
            <summary>
              {first.title} · {first.t.actor} · {group.length} 处
            </summary>
            {group.map(({ t, f, r, key: id }) => (
              <p key={id}>
                第{r.ordinal}章 · {t.thread} · {t.decision} · {t.cause || '前因待补'} →{' '}
                {t.change || '变化待补'}
                <button onClick={() => void locate(r, f.offset, f.quote)}>
                  核对关系 · {f.quote}
                </button>
              </p>
            ))}
          </details>
        ))}
      </details>
      {threads(rows).map((g) => (
        <section key={g.key}>
          <strong>
            {g.title} · {g.name}
          </strong>
          <p>
            {g.path} {g.tentative && ' · 含待核对记录'}
          </p>
          <p>
            {g.pending && '当前范围未见回收或兑现'}
            {g.seeds.length > 0 && ' · 待回收的埋设在第' + g.seeds.join('、') + '章'}
            {g.goals.length > 0 && ' · 待兑现的目标在第' + g.goals.join('、') + '章'}
          </p>
          {g.pairs.map(({ start, end, distance }) => (
            <p key={end.key}>
              <button onClick={() => void locate(start.r, start.f.offset, start.f.quote)}>
                第{start.r.ordinal}章{start.t.phase} · {start.f.quote}
              </button>
              {distance === 0 ? ' 同章 ' : ' 相隔 ' + distance + ' 章 '}
              <button onClick={() => void locate(end.r, end.f.offset, end.f.quote)}>
                第{end.r.ordinal}章{end.t.phase} · {end.f.quote}
              </button>
            </p>
          ))}
          {g.unmatched.map((row) => (
            <p key={row.key}>
              第{row.r.ordinal}章{row.t.phase}在筛选范围内未找到对应的
              {row.t.phase === '回收' ? '埋设' : '目标'}，请核对前文或筛选条件。
            </p>
          ))}
          <svg
            width="240"
            height="55"
            viewBox="-2 0 104 24"
            role="img"
            aria-label={'情绪变化 ' + g.emotions}
          >
            <path d="M0 12H100" stroke="currentColor" strokeWidth=".3" />
            <polyline points={g.curve} fill="none" stroke="currentColor" strokeWidth="1" />
          </svg>
          <p>{g.emotions}</p>
        </section>
      ))}
      {rows.map(({ i, t, r, f, title, key, proposed }) => (
        <article key={key} className="feature-card">
          <strong>
            {title} · 第{r.ordinal}章 · 故事顺序 {t.storyOrder} · {t.thread} · {t.phase}
          </strong>
          <p>
            {t.actor} {t.cause} → {t.change}
          </p>
          <p>
            情绪 <meter min={-5} max={5} value={t.emotion} />
            {t.emotion} · {t.decision} {t.comment}
          </p>
          <button onClick={() => void locate(r, f.offset, f.quote)}>原文 · {f.quote}</button>
          {proposed ? (
            <span>模型推测 · 待核对</span>
          ) : (
            <button onClick={() => remove(i)}>删除标记</button>
          )}
        </article>
      ))}
    </details>
  );
}
