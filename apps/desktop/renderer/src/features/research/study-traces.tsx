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
  const byId = new Map(items.map((i) => [i.id, i]));
  const rows = items
    .flatMap((i) => {
      const t = i.payload;
      if (t.kind !== 'trace') return [];
      const r = byId.get(t.origin.id)?.payload;
      if (r?.kind !== 'report' || (book && book !== r.origin.id)) return [];
      const f = r.findings[t.index];
      if (!f || ![t.actor, t.thread, t.decision, t.phase].some((v) => v.includes(filter)))
        return [];
      return [{ i, t, r, f, title: byId.get(r.origin.id)?.title }];
    })
    .sort(
      (a, b) =>
        a.r.origin.id.localeCompare(b.r.origin.id) ||
        (story ? a.t.storyOrder - b.t.storyOrder : 0) ||
        a.r.ordinal - b.r.ordinal ||
        a.f.offset - b.f.offset,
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
      <p>以下为作者标记。按同名线索串联，筛选后仅展示匹配记录。</p>
      {rows.map(({ i, t, r, f, title }) => (
        <article key={i.id} className="feature-card">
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
          <button onClick={() => remove(i)}>删除标记</button>
        </article>
      ))}
    </details>
  );
}
