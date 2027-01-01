import { RhythmOverview } from './rhythm-overview.js';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import type { RhythmDashboard } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { useUnsavedChangesGuard } from '../../runtime/unsaved-changes.js';

export function RhythmPanel({
  bridge,
  projectId,
  readOnly,
  onOpen,
}: {
  readonly onOpen?: (id: string) => void;
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly readOnly: boolean;
}) {
  const [dashboard, setDashboard] = useState<RhythmDashboard | null>(null);
  const [notice, setNotice] = useState('查看手动写作字数和用时。');
  const [pending, setPending] = useState(false);
  const operation = useRef({ busy: false, epoch: 0 });
  const unsaved = useUnsavedChangesGuard('统计配置');

  useEffect(() => {
    let active = true;
    const currentOperation = operation.current;
    currentOperation.epoch += 1;
    currentOperation.busy = false;
    setPending(false);
    const epoch = currentOperation.epoch;
    void bridge.rhythm.get({ projectId }, { mode: 'replace' }).then((outcome) => {
      if (!active || currentOperation.epoch !== epoch) return;
      if (outcome.state === 'success') setDashboard(outcome.data);
      else if (outcome.state === 'failure')
        setNotice(`统计读取失败 · ${authorErrorSummary(outcome.error)}`);
    });
    return () => {
      active = false;
      currentOperation.epoch += 1;
      currentOperation.busy = false;
    };
  }, [bridge, projectId]);

  const beginOperation = (): number | null => {
    if (operation.current.busy) return null;
    operation.current.busy = true;
    setPending(true);
    return operation.current.epoch;
  };

  const finishOperation = (epoch: number): void => {
    if (operation.current.epoch !== epoch) return;
    operation.current.busy = false;
    setPending(false);
  };

  const recalculate = async (): Promise<void> => {
    const epoch = beginOperation();
    if (epoch === null) return;
    try {
      const outcome = await bridge.rhythm.run({ projectId });
      if (operation.current.epoch !== epoch) return;
      if (outcome.state === 'success') {
        setDashboard(outcome.data);
        setNotice('写作统计已重新计算。');
      } else if (outcome.state === 'failure') {
        setNotice(`统计重新计算失败 · ${authorErrorSummary(outcome.error)}`);
      }
    } finally {
      finishOperation(epoch);
    }
  };

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!dashboard || readOnly) return;
    const epoch = beginOperation();
    if (epoch === null) return;
    const values = new FormData(event.currentTarget);
    try {
      const outcome = await bridge.rhythm.updateProfile({
        projectId,
        authority: 'author',
        enabled: values.get('enabled') === 'on',
        targetDailyCharacters: Number(values.get('targetDailyCharacters')),
        idleThresholdSeconds: Number(values.get('idleThresholdSeconds')),
        timeZone: String(values.get('timeZone')),
      });
      if (operation.current.epoch !== epoch) return;
      if (outcome.state === 'success') {
        unsaved.clearDirty();
        setDashboard(outcome.data);
        setNotice('写作统计设置已保存。');
      } else if (outcome.state === 'failure') {
        setNotice(`统计配置保存失败 · ${authorErrorSummary(outcome.error)}`);
      }
    } finally {
      finishOperation(epoch);
    }
  };

  if (!dashboard) {
    return (
      <section className="feature-card">
        <h2>写作统计</h2>
        <p>{notice}</p>
      </section>
    );
  }
  return (
    <section className="feature-card" data-rhythm-dashboard>
      <div className="feature-card__heading">
        <div>
          <h2>写作统计</h2>
          <p>{notice}</p>
        </div>
        <button disabled={pending} type="button" onClick={() => void recalculate()}>
          重新计算
        </button>
      </div>
      <p>
        今日人工净增 {dashboard.today.manualNetCharacters} 字 · 有效输入{' '}
        {Math.round(dashboard.today.effectiveSeconds / 60)} 分钟 · 累计人工净增{' '}
        {dashboard.cumulativeManualNetCharacters} 字
      </p>
      <p>
        统计从 {new Date(dashboard.profile.statisticsStartedAt).toLocaleString()} 开始；只计入
        人工编辑，AI采用、导入、安全替换、结构、恢复和系统变更均排除。
      </p>
      <RhythmOverview dashboard={dashboard} onOpen={onOpen} />
      <form
        className="form-grid"
        data-unsaved={unsaved.dirty ? 'true' : 'false'}
        key={`${projectId}:${dashboard.profile.statisticsStartedAt}`}
        onChange={unsaved.markDirty}
        onSubmit={(event) => void save(event)}
      >
        <label>
          <input defaultChecked={dashboard.profile.enabled} name="enabled" type="checkbox" />
          显示每日目标进度
        </label>
        <label>
          每日人工目标
          <input
            defaultValue={dashboard.profile.targetDailyCharacters}
            min="0"
            name="targetDailyCharacters"
            type="number"
          />
        </label>
        <label>
          空闲阈值（秒）
          <input
            defaultValue={dashboard.profile.idleThresholdSeconds}
            min="30"
            max="7200"
            name="idleThresholdSeconds"
            type="number"
          />
        </label>
        <label>
          时区
          <input defaultValue={dashboard.profile.timeZone} name="timeZone" />
        </label>
        <button disabled={readOnly || pending} type="submit">
          保存配置
        </button>
      </form>
      <div className="ledger-list">
        {dashboard.suggestions.map((suggestion) => (
          <article
            className="ledger-record"
            data-rhythm-priority={suggestion.priority}
            key={suggestion.suggestionId}
          >
            <h3>每日目标</h3>
            <p>{suggestion.message}</p>
            <p>{suggestion.evidence.join(' · ')}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
