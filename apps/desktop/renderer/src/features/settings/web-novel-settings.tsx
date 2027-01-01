import type { LongformAiSettings } from '@worldforge/contracts';

type Options = NonNullable<LongformAiSettings['webNovel']>;
type Method = keyof Options['methods'];

const defaults: Options = {
  enabled: false,
  reviewOnly: false,
  audience: '',
  methods: {
    opening: true,
    payoff: true,
    pacing: true,
    hook: true,
    repetition: true,
    voice: true,
  },
};

const labels: Record<Method, string> = {
  opening: '黄金三章 · 目录前三章的主角、目标和阅读期待',
  payoff: '爽点与兑现 · 铺垫、行动、结果与情绪回报',
  pacing: '节奏与转折 · 主线、支线和情感线的推进与停顿',
  hook: '章末追读 · 未决问题、下一步行动或情感余韵',
  repetition: '重复推进 · 区分有意呼应和重复交代',
  voice: '人物声音 · 对照人物设定、视角和文风要求',
};

export function WebNovelSettings({
  value = defaults,
  disabled,
  onChange,
}: {
  readonly value: Options | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: Options) => void;
}) {
  return (
    <section className="longform-ai-card" aria-labelledby="writing-mode-title">
      <h3 id="writing-mode-title">写作模式</h3>
      <label>
        <input
          type="checkbox"
          name="webNovel"
          checked={value.enabled}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, enabled: event.target.checked })}
        />
        网文模式
      </label>
      {value.enabled ? (
        <>
          <p>保存后用于本书的智能检查和候选稿复审。文学建议只供参考，不会自动返修。</p>
          <label>
            <input
              type="checkbox"
              name="reviewOnly"
              checked={value.reviewOnly}
              disabled={disabled}
              onChange={(event) => onChange({ ...value, reviewOnly: event.target.checked })}
            />
            仅审阅时使用（不影响章节规划和正文生成）
          </label>
          <label>
            题材、目标读者与连载偏好
            <textarea
              disabled={disabled}
              maxLength={300}
              value={value.audience}
              placeholder="例如慢热群像，读者关注人物关系，允许平静收尾。"
              onChange={(event) => onChange({ ...value, audience: event.target.value })}
            />
          </label>
          {(Object.keys(labels) as Method[]).map((key) => (
            <label key={key}>
              <input
                type="checkbox"
                name={key}
                disabled={disabled}
                checked={value.methods[key]}
                onChange={(event) =>
                  onChange({
                    ...value,
                    methods: { ...value.methods, [key]: event.target.checked },
                  })
                }
              />
              {labels[key]}
            </label>
          ))}
          {!Object.values(value.methods).some(Boolean) ? (
            <p>未选方法，本次保存后不附加网文指导。</p>
          ) : null}
        </>
      ) : (
        <p>普通写作。按作者要求创作，保留写作统计、样章对照和事实核对。</p>
      )}
    </section>
  );
}
