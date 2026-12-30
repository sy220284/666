import { describe, expect, it } from 'vitest';

import {
  analyzeReaderRhythm,
  type RhythmBeatEvidence,
} from '../../packages/core-service/src/reader-rhythm-evidence.js';

describe('本地读者节奏证据', () => {
  it.each([
    ['你今天吃饭了吗？', 'uncertain'],
    ['她突然停住了。', 'uncertain'],
    ['棺材旁的衣服与他的一模一样。', 'uncertain'],
    ['墓碑上的名字竟然是自己的。', 'candidate'],
    ['他必须立刻赶往出口，否则这扇门将永远消失。', 'candidate'],
    ['', 'no_text'],
  ] as const)('不会把孤立标点或关键词当作读者钩子：%s', (text, status) => {
    const result = analyzeReaderRhythm([text], [], 0, new Set<string>());
    expect(result.readerEvidence.hook.status).toBe(status);
  });

  it('只取有界章末片段，不受遥远前文和空段干扰', () => {
    const result = analyzeReaderRhythm(
      ['死去的人竟是自己。', '前文已经结束。'.repeat(80), '走吧。', '', ' '],
      [],
      0,
      new Set<string>(),
    );
    expect(result.readerEvidence.hook).toMatchObject({ status: 'uncertain' });
    expect(result.readerEvidence.hook.excerpt.length).toBeLessThanOrEqual(240);
    expect(result.readerEvidence.hook.excerpt.endsWith('走吧。')).toBe(true);
  });

  it('区分相同结果、未关联结果、短语和不同类型的文字命中', () => {
    const base: RhythmBeatEvidence = {
      title: '发现关键物品',
      goal: '寻找物品',
      coreConflict: '不得公开身份',
      expectedResult: '守卫交出密封的信',
      beatType: 'turn',
      linkedTexts: ['守卫交出密封的信。'],
    };
    const result = analyzeReaderRhythm(
      [],
      [
        base,
        { ...base, title: '重复转折', beatType: 'climax' },
        { ...base, expectedResult: '他笑了', linkedTexts: ['他笑了'] },
        { ...base, expectedResult: '同伴安全渡过河流', linkedTexts: [] },
        {
          ...base,
          expectedResult: '取得关键证物',
          beatType: 'development',
          linkedTexts: ['取得，关键证物。'],
        },
      ],
      1,
      new Set(['取得关键证物']),
    );
    expect(result.matchedTurningPointCount).toBe(1);
    expect(result.readerEvidence).toMatchObject({
      plannedBeatCount: 5,
      goalBeatCount: 5,
      tensionBeatCount: 5,
      plannedOutcomeCount: 4,
      linkedOutcomeCount: 3,
      matchedOutcomeCount: 2,
      repeatedOutcomeCount: 2,
      recordedRevealCount: 1,
    });
  });
});
