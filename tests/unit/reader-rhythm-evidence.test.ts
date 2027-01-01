import { describe, expect, it } from 'vitest';

import {
  RhythmChapterMetricSchema,
  RhythmSuggestionSchema,
} from '../../packages/contracts/src/rhythm.js';

const chapter = {
  chapterId: '00000000-0000-4000-8000-000000000001',
  ordinal: 1,
  title: '夜',
  characterCount: 800,
};

describe('写作统计只传递计数与作者目标', () => {
  it('保留章节顺序和字数，拒绝附带文学判断', () => {
    expect(RhythmChapterMetricSchema.parse(chapter)).toEqual(chapter);
    for (const key of [
      'endingHookDetected',
      'inGoldenThree',
      'readerEvidence',
      'excitementPer1000',
    ]) {
      expect(RhythmChapterMetricSchema.safeParse({ ...chapter, [key]: true }).success).toBe(false);
    }
  });

  it('仅允许作者自己的进度提醒', () => {
    const reminder = {
      suggestionId: 'pace:today',
      chapterId: null,
      priority: 'P3',
      message: '今日目标 800 字',
      evidence: [],
    };
    expect(RhythmSuggestionSchema.safeParse({ ...reminder, kind: 'update_pace' }).success).toBe(
      true,
    );
    for (const kind of ['golden_three', 'excitement_density', 'ending_hook']) {
      expect(RhythmSuggestionSchema.safeParse({ ...reminder, kind }).success).toBe(false);
    }
  });
});
