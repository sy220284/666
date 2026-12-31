import { useState } from 'react';
import type { RhythmDashboard } from '@worldforge/contracts';

export function writingCalendar(today: string, days: RhythmDashboard['days']) {
  const anchor = Date.parse(today + 'T00:00:00Z');
  if (!Number.isFinite(anchor)) return [];
  const byDay = new Map(days.map((item) => [item.day, item]));
  return Array.from({ length: 28 }, (_, index) => {
    const day = new Date(anchor - (27 - index) * 86400000).toISOString().slice(0, 10);
    return { day, record: byDay.get(day) };
  });
}

export function rhythmRanges(chapters: RhythmDashboard['chapters']) {
  const size = Math.max(1, Math.ceil(chapters.length / 12));
  return Array.from({ length: Math.ceil(chapters.length / size) }, (_, i) => {
    const group = chapters.slice(i * size, (i + 1) * size);
    const characters = group.reduce((n, c) => n + c.characterCount, 0);
    const hits = group.reduce((n, c) => n + c.excitementBeatCount, 0);
    return { group, characters, density: characters ? (1000 * hits) / characters : 0 };
  });
}

export function RhythmOverview({
  dashboard,
  onOpen,
}: {
  dashboard: RhythmDashboard;
  onOpen?: ((id: string) => void) | undefined;
}) {
  const [selected, setSelected] = useState('');
  const [date, setDate] = useState('');
  const calendar = writingCalendar(dashboard.today.day, dashboard.days);
  const day = calendar.find((d) => d.day === date) ?? calendar.at(-1);
  const target = dashboard.profile.targetDailyCharacters;
  const ranges = rhythmRanges(dashboard.chapters);
  const peak = Math.max(0, ...ranges.map((r) => r.density)) || 1;
  const active = ranges.find((r) => r.group[0]?.chapterId === selected);
  return (
    <details className="rhythm-overview">
      <summary>近四周写作日历与全书节奏</summary>
      <p>
        近 28 天人工净增{' '}
        {calendar.reduce((sum, d) => sum + (d.record?.manualNetCharacters ?? 0), 0)} 字 ·{' '}
        {dashboard.profile.timeZone} · 深色表示达到当前日目标，横线表示无记录。
      </p>
      <div className="writing-calendar">
        {calendar.map(({ day: key, record }) => {
          const count = record?.manualNetCharacters;
          const level =
            count === undefined
              ? 'none'
              : count <= 0
                ? 'edit'
                : target > 0 && count >= target
                  ? 'goal'
                  : 'gain';
          return (
            <button
              key={key}
              type="button"
              data-level={level}
              aria-pressed={day?.day === key}
              aria-label={
                key + ' ' + (count === undefined ? '无记录' : '人工净增 ' + count + ' 字')
              }
              onClick={() => setDate(key)}
            >
              {key.slice(5)}
              <br />
              {count ?? '—'}
            </button>
          );
        })}
      </div>
      {day && (
        <p aria-live="polite">
          {day.day} ·{' '}
          {day.record
            ? '人工净增 ' +
              day.record.manualNetCharacters +
              ' 字，输入 ' +
              Math.round(day.record.effectiveSeconds / 60) +
              ' 分钟'
            : '无人工编辑记录'}
        </p>
      )}
      <h3>按目录顺序查看转折密度</h3>
      <p>
        按区间总命中数除以总字数折算每千字命中。条长相对本书最高值，选择区间可查看各章。空章不计入字数。
      </p>
      {ranges.length === 0 && <p>尚无章节。</p>}
      {ranges.map(({ group, density, characters }) => {
        const first = group[0]!;
        const last = group[group.length - 1]!;
        return (
          <button
            className="rhythm-range"
            key={first.chapterId}
            type="button"
            aria-pressed={active?.group[0] === first}
            onClick={() => setSelected(selected === first.chapterId ? '' : first.chapterId)}
          >
            第 {first.ordinal}
            {last !== first ? '–' + last.ordinal : ''} 章
            <meter aria-label="转折密度" min={0} max={peak} value={density} />
            {characters ? density.toFixed(2) + '/千字' : '无正文'}
          </button>
        );
      })}
      {active?.group.map((c) => (
        <p key={c.chapterId}>
          {onOpen ? (
            <button type="button" onClick={() => onOpen(c.chapterId)}>
              打开第 {c.ordinal} 章 · {c.title}
            </button>
          ) : (
            c.title
          )}{' '}
          · {c.characterCount} 字 · 命中 {c.excitementBeatCount} 次 · 揭示{' '}
          {c.readerEvidence.recordedRevealCount} 次
        </p>
      ))}
    </details>
  );
}
