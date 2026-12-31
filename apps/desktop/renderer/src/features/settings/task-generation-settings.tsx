import { useState } from 'react';
import {
  modelParameterSupport,
  type LongformAiSettings,
  type ProviderSummary,
} from '@worldforge/contracts';

type Route = LongformAiSettings['taskRoutes'][number];
type Parameters = NonNullable<Route['parameters']>;

const RECOMMENDATIONS = {
  skeleton: { temperature: 0.7, reasoningEffort: 'medium' },
  chapter: { temperature: 0.8, reasoningEffort: 'low' },
  rewrite: { temperature: 0.5, reasoningEffort: 'low' },
  merge: { temperature: 0.4, reasoningEffort: 'medium' },
  validate: { temperature: 0.1, reasoningEffort: 'medium' },
  state_extract: { temperature: 0.1, reasoningEffort: 'low' },
  idea_explore: { temperature: 1, reasoningEffort: 'medium' },
  journal_summarize: { temperature: 0.2, reasoningEffort: 'low' },
} as const;

/** Preserve intermediate keystrokes; only publish a valid value on blur. */
function TaskNumericInput({
  label,
  ariaLabel,
  value,
  min,
  max,
  integer,
  placeholder,
  disabled,
  onCommit,
}: {
  readonly label: string;
  readonly ariaLabel: string;
  readonly value: number | undefined;
  readonly min: number;
  readonly max: number;
  readonly integer: boolean;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly onCommit: (value: number | undefined) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  function commit() {
    if (disabled || draft === null) return;
    setDraft(null);
    const entered = draft.trim();
    if (entered === '') {
      setInvalid(false);
      onCommit(undefined);
      return;
    }
    const parsed = Number(entered);
    const numeric = integer ? /^\d+$/u : /^(?:\d+(?:\.\d*)?|\.\d+)$/u;
    if (
      !numeric.test(entered) ||
      !Number.isFinite(parsed) ||
      parsed < min ||
      parsed > max ||
      (integer && !Number.isInteger(parsed))
    ) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onCommit(parsed);
  }
  return (
    <label>
      <span>{label}</span>
      <input
        aria-label={ariaLabel}
        aria-invalid={invalid}
        type="text"
        inputMode={integer ? 'numeric' : 'decimal'}
        placeholder={placeholder}
        value={draft ?? value?.toString() ?? ''}
        disabled={disabled}
        onChange={(event) => {
          if (disabled) return;
          setDraft(event.target.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            setDraft(null);
            setInvalid(false);
          }
        }}
      />
      {invalid ? (
        <small role="status">
          请输入 {min} 至 {max} 之间的{integer ? '整数' : '数值'}，已保留原值。
        </small>
      ) : null}
    </label>
  );
}

export function TaskGenerationSettings({
  taskType,
  parameters,
  provider,
  disabled,
  onChange,
}: {
  readonly taskType: Route['taskType'];
  readonly parameters: Parameters | undefined;
  readonly provider: ProviderSummary | undefined;
  readonly disabled: boolean;
  readonly onChange: (parameters: Parameters) => void;
}) {
  const support = provider ? modelParameterSupport(provider) : undefined;
  const incompatible =
    support &&
    ((parameters?.temperature !== undefined &&
      (support.temperatureMax === null || parameters.temperature > support.temperatureMax)) ||
      (parameters?.reasoningEffort !== undefined &&
        !support.reasoningEfforts.includes(parameters.reasoningEffort)));
  function update<Key extends keyof Parameters>(key: Key, value: Parameters[Key] | undefined) {
    if (disabled) return;
    const next = { ...parameters };
    if (value === undefined) delete next[key];
    else next[key] = value;
    onChange(next);
  }
  return (
    <details className="task-generation-settings">
      <summary>生成设置</summary>
      {!provider ? <p>选定首选连接后，可调整表达和思考方式。</p> : null}
      {incompatible ? <p role="alert">当前连接不支持已保存的设置，请恢复自动或重新选择。</p> : null}
      <TaskNumericInput
        key={`temperature:${provider?.id ?? ''}:${parameters?.temperature ?? ''}:${support?.temperatureMax ?? ''}:${disabled}`}
        label="表达变化"
        ariaLabel="表达变化"
        value={parameters?.temperature}
        min={0}
        max={support?.temperatureMax ?? 2}
        integer={false}
        placeholder="自动"
        disabled={disabled || !support || support.temperatureMax === null}
        onCommit={(value) => update('temperature', value)}
      />
      {support?.temperatureMax !== null && support ? (
        <small>数值低更稳定，数值高更多样。</small>
      ) : null}
      <label>
        <span>思考强度</span>
        <select
          aria-label="思考强度"
          value={parameters?.reasoningEffort ?? ''}
          disabled={disabled || !support?.reasoningEfforts.length}
          onChange={(event) => {
            if (!support?.reasoningEfforts.length) return;
            const value = event.target.value;
            if (value === '' || value === 'low' || value === 'medium' || value === 'high')
              update('reasoningEffort', value === '' ? undefined : value);
          }}
        >
          <option value="">自动</option>
          {(support?.reasoningEfforts ?? []).map((effort) => (
            <option key={effort} value={effort}>
              {{ low: '简短', medium: '均衡', high: '深入' }[effort]}
            </option>
          ))}
        </select>
      </label>
      <TaskNumericInput
        key={`budget:${parameters?.maxOutputTokens ?? ''}:${disabled}`}
        label={support?.outputBudget === 'local_estimate' ? '本机输出预算' : '输出预算'}
        ariaLabel="输出预算"
        value={parameters?.maxOutputTokens}
        min={512}
        max={1000000}
        integer
        placeholder="按任务自动"
        disabled={disabled}
        onCommit={(value) => update('maxOutputTokens', value)}
      />
      <small>
        {support?.outputBudget === 'local_estimate'
          ? '按可见文字估算，到量后停止接收；不限制远端思考或套餐用量。'
          : '以词元计，通常包含思考和正文；留空沿用任务默认。'}
      </small>
      <div className="settings-inline-actions">
        <button
          className="quiet-button"
          type="button"
          disabled={disabled || !support}
          onClick={() => {
            if (disabled || !support) return;
            const recommendation = RECOMMENDATIONS[taskType];
            onChange({
              ...(parameters?.maxOutputTokens === undefined
                ? {}
                : { maxOutputTokens: parameters.maxOutputTokens }),
              ...(support?.temperatureMax === null || !support
                ? {}
                : { temperature: Math.min(support.temperatureMax, recommendation.temperature) }),
              ...(support?.reasoningEfforts.includes(recommendation.reasoningEffort)
                ? { reasoningEffort: recommendation.reasoningEffort }
                : {}),
            });
          }}
        >
          按任务推荐
        </button>
        <button
          className="quiet-button"
          type="button"
          disabled={disabled}
          onClick={() => {
            if (!disabled) onChange({});
          }}
        >
          恢复自动
        </button>
      </div>
    </details>
  );
}
