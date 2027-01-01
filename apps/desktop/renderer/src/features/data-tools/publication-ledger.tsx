import { useState } from 'react';
import type { PublicationInput, ExportVersionCatalog } from '@worldforge/contracts';

function localDay() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
export function PublicationLedger({
  catalog,
  disabled,
  save,
}: {
  catalog: ExportVersionCatalog;
  disabled: boolean;
  save: (input: PublicationInput) => Promise<void>;
}) {
  const [platform, setPlatform] = useState('默认平台');
  const [day, setDay] = useState(localDay);
  const [rate, setRate] = useState(2);
  const [id, setId] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState<PublicationInput | null>(null);
  const all = catalog.publications ?? [];
  const records = all.filter((r) => r.platform === platform.trim());
  const byChapter = new Map(records.map((r) => [r.chapterId, r]));
  const finals = catalog.versions.filter((v) => v.finalized);
  const current = finals.find((v) => v.versionId === id);
  const existing = current && byChapter.get(current.chapterId);
  const available = finals.filter((v) => !byChapter.has(v.chapterId));
  const scheduled = records.filter((r) => r.state === 'scheduled').length;
  const titles = new Map(catalog.versions.map((v) => [v.versionId, v]));
  const request = (state: PublicationInput['state']) => {
    if (current)
      setConfirm({
        projectId: catalog.projectId,
        platform: platform.trim(),
        day,
        versionId: current.versionId,
        state,
        remove: false,
      });
  };
  return (
    <details className="feature-card" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>存稿与发布记录</summary>
      {expanded && (
        <>
          <p>仅在本机登记。复制和导出不会自动标记发布，也不会向平台发文。</p>
          <fieldset disabled={disabled || !!confirm}>
            <div className="inline-actions">
              <label>
                平台
                <input
                  list="publication-platforms"
                  maxLength={60}
                  value={platform}
                  onChange={(e) => setPlatform(e.currentTarget.value)}
                />
              </label>
              <datalist id="publication-platforms">
                {[...new Set(all.map((r) => r.platform))].map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <label>
                每日更新章数
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={rate}
                  onChange={(e) =>
                    setRate(Math.min(100, Math.max(1, Math.floor(Number(e.currentTarget.value)))))
                  }
                />
              </label>
            </div>
            <p>
              未排期定稿 {available.length} 章，可更 {Math.floor(available.length / rate)} 整天 ·
              已排期 {scheduled} 章 · 已发布 {records.length - scheduled} 章
            </p>
            <div className="inline-actions">
              <label>
                章节定稿
                <select
                  value={current?.versionId ?? ''}
                  onChange={(e) => setId(e.currentTarget.value)}
                >
                  <option value="">选择章节</option>
                  {finals.map((v) => (
                    <option key={v.versionId} value={v.versionId}>
                      {v.volumeTitle} · {v.chapterTitle} · {v.versionTitle}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                日期
                <input type="date" value={day} onChange={(e) => setDay(e.currentTarget.value)} />
              </label>
              {!existing || (existing.versionId === id && existing.state === 'scheduled') ? (
                <>
                  <button
                    type="button"
                    disabled={!current || !day || !platform.trim()}
                    onClick={() => request('scheduled')}
                  >
                    登记排期
                  </button>
                  <button
                    type="button"
                    disabled={!current || !day || !platform.trim() || day > localDay()}
                    onClick={() => request('published')}
                  >
                    登记已发布
                  </button>
                </>
              ) : (
                <p>本章已有记录，若需替换请先撤销原记录。</p>
              )}
            </div>
            {records.map((r) => (
              <div className="inline-actions" key={r.chapterId}>
                <span>
                  {r.day} · {r.state === 'published' ? '已发布' : '已排期'} ·{' '}
                  {titles.get(r.versionId)?.chapterTitle} · {titles.get(r.versionId)?.versionTitle}
                  {!titles.get(r.versionId)?.finalized ? '（非当前定稿）' : ''}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setConfirm({
                      projectId: catalog.projectId,
                      versionId: r.versionId,
                      state: r.state,
                      day: r.day,
                      platform: r.platform,
                      remove: true,
                    })
                  }
                >
                  撤销记录
                </button>
              </div>
            ))}
          </fieldset>
          {confirm && (
            <div className="inline-actions">
              <p>
                {confirm.remove ? '撤销' : '确认登记'} · {confirm.platform} · {confirm.day} ·{' '}
                {titles.get(confirm.versionId)?.chapterTitle} ·{' '}
                {titles.get(confirm.versionId)?.versionTitle} ·{' '}
                {confirm.state === 'published' ? '已发布' : '已排期'}
              </p>
              <button
                type="button"
                disabled={disabled}
                onClick={async () => {
                  setConfirm(null);
                  await save(confirm);
                }}
              >
                确认
              </button>
              <button type="button" onClick={() => setConfirm(null)}>
                取消
              </button>
            </div>
          )}
        </>
      )}
    </details>
  );
}
