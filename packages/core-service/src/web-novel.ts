import type { ConstraintPackageBuildInput, LongformAiSettings } from '@worldforge/contracts';

type Options = NonNullable<LongformAiSettings['webNovel']>;
type Method = keyof Options['methods'];

const guidance: Record<Method, string> = {
  opening: [
    '黄金三章：结合当前章序和已有前文，关注主角处境、目标、阻力和阅读期待的建立。',
    '允许慢热或群像，不要求每章交齐要素。',
  ].join(''),
  payoff: [
    '爽点与兑现：从铺垫、人物选择、代价到结果，辨别能力展示、逆转、关系变化或情绪回报。',
    '区分预告和真实兑现，不按次数打分。',
  ].join(''),
  pacing: [
    '节奏与转折：观察主线、支线和情感线的信息增量、张弛与转场。',
    '用具体变化说明停滞或过密，保留必要休整，不设每千字指标。',
  ].join(''),
  hook: [
    '章末追读：结合收束处的原文，考虑未决选择、后果、下一步目标或情感余韵。',
    '尊重完整收束，不强加悬疑、问句或断章。',
  ].join(''),
  repetition: [
    '重复推进：对照可用前文，区分信息复述、同一目标反复承诺和有新代价或新视角的呼应。',
    '没有前文依据时不推断重复。',
  ].join(''),
  voice: [
    '人物声音：对照已确认的人设、人物知情范围、叙事视角和作者所选文风。',
    '尊重有意反差，不按句长或对白比例判优劣。',
  ].join(''),
};

const prefix = 'web-novel-v1:';

export function webNovelGuide(
  options: Options | undefined,
  task: ConstraintPackageBuildInput['taskType'],
  ordinal: number,
) {
  const review = task === 'validate';
  if (!options?.enabled) return null;
  const writing = task === 'chapter' || task === 'skeleton';
  if (!review && (!writing || options.reviewOnly)) return null;
  const keys = Object.keys(guidance) as Method[];
  const selected = keys.filter((key) => {
    if (key === 'opening' && ordinal > 3) return false;
    return options.methods[key];
  });
  if (!selected.length && !review) return null;
  const scope = review
    ? '按所选方法引用本章原文，说明读者感受与可选调整。证据不足可不提建议，文学意见不得升为事实冲突。'
    : '按需采用作者选择的连载写法，服从本章要求与设定，不为凑齐方法增写事件。';
  return {
    sourceId: prefix + selected.join(','),
    content: {
      scope,
      ordinal,
      audience: selected.length ? options.audience : '',
      methods: selected.map((key) => ({
        method: review ? `semantic.${key}` : key,
        guidance: guidance[key],
      })),
    },
  };
}

export function webNovelReviewScope(sources: unknown): (type: string) => boolean {
  const entries: unknown[] = Array.isArray(sources) ? sources : [];
  for (const item of entries) {
    if (
      item &&
      typeof item === 'object' &&
      'sourceType' in item &&
      item.sourceType === 'project_brief' &&
      'sourceId' in item &&
      typeof item.sourceId === 'string' &&
      item.sourceId.startsWith(prefix)
    ) {
      const allowed = new Set(item.sourceId.slice(prefix.length).split(','));
      return (type) => {
        const key = type.replace(/^semantic\./u, '');
        return !Object.hasOwn(guidance, key) || allowed.has(key);
      };
    }
  }
  // Ordinary projects retain their existing explicit author instructions.
  return () => true;
}
