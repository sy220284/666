import type { RhythmDashboard } from '@worldforge/contracts';

type ReaderEvidence = RhythmDashboard['chapters'][number]['readerEvidence'];
type HookEvidence = ReaderEvidence['hook'];

export interface RhythmBeatEvidence {
  readonly title: string;
  readonly goal: string;
  readonly coreConflict: string;
  readonly expectedResult: string;
  readonly beatType: string;
  readonly linkedTexts: readonly string[];
}

const minimumMatchLength = 6;
const turningPointTypes = new Set(['turn', 'climax', 'resolution']);

/** Conservative literal matching; this is neither entailment nor reader satisfaction. */
function normalizeOutcome(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function outcomeWitness(text: string, plannedResult: string, outcome: string): string | undefined {
  const literalIndex = text.indexOf(plannedResult.trim());
  if (literalIndex >= 0) {
    return text.slice(Math.max(0, literalIndex - 20), literalIndex + 220).trim();
  }
  // Match normalized wording only within one bounded actual sentence. Do not
  // concatenate unrelated sentences or invent a quotation from the plan.
  return text
    .split(/(?<=[。！？!?；;])\s*/u)
    .map((sentence) => sentence.trim())
    .find((sentence) => sentence.length <= 240 && normalizeOutcome(sentence).includes(outcome));
}

function tailText(texts: readonly string[]): string {
  let tail = '';
  for (let index = texts.length - 1; index >= 0 && tail.length < 240; index -= 1) {
    const text = texts[index]?.trim() ?? '';
    if (text) tail = text.slice(-240) + (tail ? '\n' + tail : '');
  }
  return tail.slice(-240);
}

function endingEvidence(texts: readonly string[]): HookEvidence {
  const excerpt = tailText(texts);
  if (!excerpt) return { status: 'no_text', reason: '当前稿没有可供分析的章末文字。', excerpt };

  const closing = excerpt
    .split(/(?<=[。！？!?；;])\s*/u)
    .filter((text) => text.trim())
    .slice(-2)
    .join('');
  // A cue must connect multiple meaningful pieces of the closing scene. A question
  // mark, surprise word, or isolated object name is never sufficient.
  const identityGap =
    /(?:遗体|尸体|棺材|墓碑|遗像|失踪|死去|已故|镜中|旧照片)/u.test(closing) &&
    /(?:和|与|跟)[^。！？!?]{0,18}(?:长得|长相|面孔|五官|容貌|相貌|脸|指纹|身份|名字)[^。！？!?]{0,8}(?:一模一样|完全相同|分毫不差)|(?:长相|面孔|五官|容貌|相貌|脸|指纹|身份|名字)[^。！？!?]{0,18}(?:和|与|跟)[^。！？!?]{1,18}(?:一模一样|完全相同|分毫不差)|(?:竟(?:然)?是|居然是|原来是|正是|就是)[^。！？!?]{0,18}(?:自己|本人|失踪的人|死去的人)/u.test(
      closing,
    );
  const pendingConsequence =
    /(?:必须|只剩|来不及|倒计时|最后一次|最后机会)/u.test(closing) &&
    /(?:否则|不然|一旦|再不|如果)[^。！？!?]{0,45}(?:消失|失去|来不及|永远|再也|危险|无法|死)/u.test(
      closing,
    );
  if (identityGap) {
    return {
      status: 'candidate',
      reason: '章末同时出现身份异常和对应关系，可能形成等待解释的信息差。',
      excerpt,
    };
  }
  if (pendingConsequence) {
    return {
      status: 'candidate',
      reason: '章末同时给出尚未完成的迫切行动与具体后果，可能形成后续期待。',
      excerpt,
    };
  }
  return {
    status: 'uncertain',
    reason: '仅从局部文字无法确认读者是否留下了值得追读的疑问；问号、情绪词本身不是证据。',
    excerpt,
  };
}

/**
 * Derive reviewable local evidence from the author's plan and current linked prose.
 * A plan, even a climax, is not evidence that the reader received a payoff.
 * Previous chapters supply only literal duplicate-result candidates.
 */
export function analyzeReaderRhythm(
  texts: readonly string[],
  beats: readonly RhythmBeatEvidence[],
  recordedRevealCount: number,
  previousOutcomes: ReadonlySet<string>,
): {
  readonly readerEvidence: ReaderEvidence;
  readonly matchedTurningPointCount: number;
  readonly outcomeKeys: readonly string[];
} {
  const planned = new Set<string>();
  const linked = new Set<string>();
  const matched = new Set<string>();
  const repeated = new Set<string>();
  const matchedTurningPoints = new Set<string>();
  const outcomeEvidence: string[] = [];
  let goalBeatCount = 0;
  let tensionBeatCount = 0;

  for (const beat of beats) {
    if (beat.goal.trim()) goalBeatCount += 1;
    if (beat.coreConflict.trim()) tensionBeatCount += 1;
    const outcome = normalizeOutcome(beat.expectedResult);
    if (!outcome) continue;
    if (planned.has(outcome) || previousOutcomes.has(outcome)) repeated.add(outcome);
    planned.add(outcome);
    if (!beat.linkedTexts.some((text) => text.trim())) continue;
    linked.add(outcome);
    if (outcome.length < minimumMatchLength) continue;
    let witness: string | undefined;
    for (const text of beat.linkedTexts) {
      witness = outcomeWitness(text, beat.expectedResult, outcome);
      if (witness !== undefined) break;
    }
    if (witness === undefined) continue;
    if (!matched.has(outcome) && outcomeEvidence.length < 3) {
      outcomeEvidence.push(`场景「${beat.title.slice(0, 120)}」关联原文：「${witness}」`);
    }
    matched.add(outcome);
    if (turningPointTypes.has(beat.beatType)) matchedTurningPoints.add(outcome);
  }

  return {
    readerEvidence: {
      plannedBeatCount: beats.length,
      goalBeatCount,
      tensionBeatCount,
      plannedOutcomeCount: planned.size,
      linkedOutcomeCount: linked.size,
      matchedOutcomeCount: matched.size,
      repeatedOutcomeCount: repeated.size,
      recordedRevealCount,
      outcomeEvidence,
      hook: endingEvidence(texts),
    },
    matchedTurningPointCount: matchedTurningPoints.size,
    outcomeKeys: [...planned],
  };
}
